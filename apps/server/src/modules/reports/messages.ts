import { sql } from 'drizzle-orm';
import { SYSTEM_TEMPLATES } from '../messaging/catalogue.js';
import { bucketIndex } from './range.js';
import { column, isoDay, metric, query, ratio, sum, within, type ReportContext, type ReportDefinition } from './report.js';

interface SentMessages {
  day: string;
  channel: 'email' | 'sms';
  templateKey: string | null;
  templateId: string | null;
  template: string | null;
  automationId: string | null;
  automation: string | null;
  broadcastId: string | null;
  broadcast: string | null;
  sent: number;
  delivered: number;
  bounced: number;
  complained: number;
  unsubscribed: number;
}

/** Only numbers: neither who a message went to nor what it said leaves this query. */
const sentMessages = (ctx: ReportContext): Promise<SentMessages[]> =>
  ctx.once('messages', () =>
    query<SentMessages>(
      ctx.tx,
      sql`with m as (
          select ${isoDay(sql`m.sent_at`, ctx.zone)} as day, m.channel, m.template_key, m.template_id, m.automation_id, m.broadcast_id, count(*)::int as sent,
            (count(*) filter (where m.status in ('delivered', 'complained')))::int as delivered, (count(*) filter (where m.status = 'bounced'))::int as bounced,
            (count(*) filter (where m.status = 'complained'))::int as complained, count(u.message_id)::int as unsubscribed
          from messages m
          left join (select distinct message_id from message_consents where message_id is not null and source = 'unsubscribe_link' and not granted) u on u.message_id = m.id
          where ${within(sql`m.sent_at`, ctx.range, ctx.zone)} and m.status in ('sent', 'delivered', 'bounced', 'complained')
          group by 1, 2, 3, 4, 5, 6
        )
        select m.day, m.channel, m.template_key as "templateKey", m.template_id as "templateId", t.name as template, m.automation_id as "automationId", a.name as automation,
          m.broadcast_id as "broadcastId", b.name as broadcast, m.sent, m.delivered, m.bounced, m.complained, m.unsubscribed
        from m left join message_templates t on t.id = m.template_id left join automations a on a.id = m.automation_id left join broadcasts b on b.id = m.broadcast_id`,
    ),
  );

function outcome(rows: SentMessages[]) {
  const [sent, delivered, bounced] = [sum(rows, (r) => r.sent), sum(rows, (r) => r.delivered), sum(rows, (r) => r.bounced)];
  return {
    messages_sent: sent,
    messages_delivered: delivered,
    delivery_rate: delivered + bounced === 0 ? null : ratio(delivered, sent),
    messages_bounced: bounced,
    messages_complained: sum(rows, (r) => r.complained),
    messages_unsubscribed: sum(rows, (r) => r.unsubscribed),
  };
}

const OUTCOME = [
  metric('messages_sent'), metric('messages_delivered'), metric('delivery_rate'), metric('messages_bounced'), metric('messages_complained'), metric('messages_unsubscribed'),
];

const CHANNELS = { email: 'Email', sms: 'Text' } as const;

function templateOf(m: SentMessages): string {
  if (m.templateKey) return SYSTEM_TEMPLATES.get(m.templateKey)?.name ?? m.templateKey;
  if (m.templateId) return m.template ?? 'Deleted templates';
  return m.broadcastId ? 'Broadcasts' : 'Written by hand';
}

const ranked = (rows: SentMessages[], id: (m: SentMessages) => string, name: (m: SentMessages) => string) =>
  [...Map.groupBy(rows, (m) => `${m.channel} ${id(m)}`).values()]
    .map((own) => ({ name: name(own[0]!), channel: CHANNELS[own[0]!.channel], ...outcome(own) }))
    .sort((a, b) => b.messages_sent - a.messages_sent || a.name.localeCompare(b.name));

export const messagesReport: ReportDefinition = {
  headline: [],

  async figures(ctx) {
    const o = outcome(await sentMessages(ctx));
    return OUTCOME.map(({ key }) => ({ metric: key as keyof typeof o, value: o[key as keyof typeof o] }));
  },

  sections: {
    async over_time(ctx) {
      const at = bucketIndex(ctx.buckets);
      const own = Map.groupBy(await sentMessages(ctx), (m) => at(m.day));
      return {
        title: 'Messages over time',
        note: null,
        chart: { type: 'columns', y: ['messages_sent'] },
        columns: [column('date', 'From', 'date'), ...OUTCOME],
        rows: ctx.buckets.map((b, i) => ({ date: b.from, ...outcome(own.get(i) ?? []) })),
      };
    },

    async templates(ctx) {
      return {
        title: 'By template',
        note: null,
        chart: { type: 'bars', y: ['messages_sent'] },
        columns: [column('name', 'Template'), column('channel', 'Sent as'), ...OUTCOME],
        rows: ranked(await sentMessages(ctx), (m) => (m.template ? m.templateId! : templateOf(m)), templateOf),
      };
    },

    async automations(ctx) {
      return {
        title: 'By automation',
        note: 'Messages of automations that have been deleted are only in the other tables.',
        chart: { type: 'bars', y: ['messages_sent'] },
        columns: [column('name', 'Automation'), column('channel', 'Sent as'), ...OUTCOME],
        rows: ranked((await sentMessages(ctx)).filter((m) => m.automationId), (m) => m.automationId!, (m) => m.automation!),
      };
    },

    async broadcasts(ctx) {
      return {
        title: 'By broadcast',
        note: null,
        chart: { type: 'bars', y: ['messages_sent'] },
        columns: [column('name', 'Broadcast'), column('channel', 'Sent as'), ...OUTCOME],
        rows: ranked((await sentMessages(ctx)).filter((m) => m.broadcastId), (m) => m.broadcastId!, (m) => m.broadcast!),
      };
    },
  },
};
