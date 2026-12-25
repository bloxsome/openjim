'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, errorMessage, failure, newRequestId, type Audience, type AudienceFilter, type Broadcast, type MessageTemplate } from '@/lib/api';
import { useDebounced, useLoad, useUnsavedWarning } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Badge, Card, ErrorNote, Field, Form, LoadError, Loading, Modal, Notice, Select, type Tone } from '@/app/ui';
import { oneOf } from './choice';
import { ConditionFields, conditionsBody, people, Reasons, type PeopleConditions } from './audience';
import { LivePreview, sharedFields, type Channel } from './messages';
import { MessageFields } from './template-editor';

const statuses: Record<Broadcast['status'], [string, Tone]> = {
  preparing: ['Preparing', 'info'],
  sending: ['Sending', 'info'],
  done: ['Done', 'good'],
  canceled: ['Canceled', 'neutral'],
};
export const BroadcastStatus = ({ status }: { status: Broadcast['status'] }) => <Badge tone={statuses[status][1]}>{statuses[status][0]}</Badge>;

const LEAVE = 'Leave without sending? This broadcast will be lost.';
const DAYS_PROBLEM = 'The number of days is a whole number from 1 to 3650.';

/** Days typed into a filter field: undefined when empty, null when not a number the API takes. */
function parseDays(typed: string): number | undefined | null {
  const value = typed.trim();
  if (value === '') return undefined;
  const n = /^\d+$/.test(value) ? Number(value) : 0;
  return n >= 1 && n <= 3650 ? n : null;
}

const countAudience = (orgId: string, channel: Channel, filter: AudienceFilter) =>
  api.POST('/v1/orgs/{orgId}/broadcasts/audience', { params: { path: { orgId } }, body: { channel, filter } });

export function BroadcastComposer() {
  const router = useRouter();
  const { orgId } = useStaff();
  // One id per broadcast composed: sending again after a lost answer finds the broadcast already made.
  const [requestId, setRequestId] = useState(newRequestId);
  const [name, setName] = useState('');
  const [conditions, setConditions] = useState<PeopleConditions>({ personStatus: [], planIds: [] });
  const [absent, setAbsent] = useState('');
  const [present, setPresent] = useState('');
  const [channel, setChannel] = useState<Channel>('email');
  const [templateId, setTemplateId] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [asking, setAsking] = useState<Audience>();
  const [created, setCreated] = useState(false);
  const templates = useLoad<MessageTemplate[]>(() => api.GET('/v1/orgs/{orgId}/message-templates', { params: { path: { orgId } } }), [orgId]);
  const own = (templates.data ?? []).filter((t) => t.key === null && t.channel === channel);
  const template = own.find((t) => t.id === templateId);
  useUnsavedWarning(!created && (name.trim() !== '' || body.trim() !== ''), LEAVE);

  const noCheckinDays = parseDays(absent);
  const checkedInWithinDays = parseDays(present);
  const filter: AudienceFilter | undefined =
    noCheckinDays === null || checkedInWithinDays === null
      ? undefined
      : {
          ...conditionsBody(conditions),
          ...(noCheckinDays ? { noCheckinDays } : {}),
          ...(checkedInWithinDays ? { checkedInWithinDays } : {}),
        };

  async function review() {
    if (name.trim() === '') return 'Give the broadcast a name.';
    if (!filter) return DAYS_PROBLEM;
    if (!template && body.trim() === '') return 'Write the message.';
    if (!template && channel === 'email' && subject.trim() === '') return 'Write a subject.';
    // Counted afresh, so that the number confirmed is the number now.
    const { data, error } = await countAudience(orgId, channel, filter);
    if (!data) return errorMessage(error, 'Could not count the people');
    if (data.reachable === 0) return 'Nobody can get this message as it is now. See “Who gets it” for the reasons.';
    setAsking(data);
  }

  async function send() {
    const result = await api.POST('/v1/orgs/{orgId}/broadcasts', {
      params: { path: { orgId } },
      body: {
        requestId,
        name: name.trim(),
        filter: filter!,
        ...(template ? { templateId: template.id! } : { message: { channel, body, ...(channel === 'email' ? { subject: subject.trim() } : {}) } }),
      },
    });
    const message = failure(result, 'Could not create the broadcast');
    if (message) return message;
    setRequestId(newRequestId());
    setCreated(true);
    router.push(`/messages/broadcasts/${result.data!.id}`);
  }

  return (
    <>
      <p className="mb-3 text-sm">
        <Link href="/messages/broadcasts" className="text-brand-ink underline">
          ← Broadcasts
        </Link>
      </p>
      <h2 className="mb-4 text-lg font-semibold">New broadcast</h2>
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <div className="min-w-0">
          <Form submit="Review and send" busy="Counting…" onSubmit={review} className="space-y-6">
            <Card title="Who">
              <div className="space-y-5">
                <Field label="Broadcast name" required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} hint="Only staff see this." autoComplete="off" />
                <p className="text-sm text-muted">Everyone, unless you narrow it down. People must meet every condition you set.</p>
                <ConditionFields value={conditions} onChange={setConditions} planHint="People with a current membership or pack." />
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field
                    label="Not checked in for (days)"
                    inputMode="numeric"
                    value={absent}
                    onChange={(event) => setAbsent(event.target.value)}
                    hint="Includes people who never have."
                    autoComplete="off"
                  />
                  <Field
                    label="Checked in within (days)"
                    inputMode="numeric"
                    value={present}
                    onChange={(event) => setPresent(event.target.value)}
                    hint="At least one check-in."
                    autoComplete="off"
                  />
                </div>
                {!filter && <ErrorNote>{DAYS_PROBLEM}</ErrorNote>}
              </div>
            </Card>
            <Card title="Message">
              <div className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Select
                    label="Send by"
                    value={channel}
                    onChange={(event) => {
                      setChannel(oneOf(['email', 'sms'], event.target.value) ?? channel);
                      setTemplateId('');
                    }}
                  >
                    <option value="email">Email</option>
                    <option value="sms">Text</option>
                  </Select>
                  <Select
                    label="Message to send"
                    value={templateId}
                    onChange={(event) => setTemplateId(event.target.value)}
                    hint={templates.data && own.length === 0 ? `Your gym has no ${channel === 'email' ? 'email' : 'text'} templates yet.` : undefined}
                  >
                    <option value="">Write it here</option>
                    {own.map((t) => (
                      <option key={t.id} value={t.id!}>
                        {t.name}
                      </option>
                    ))}
                  </Select>
                </div>
                <LoadError error={templates.error} onRetry={templates.reload} />
                {template ? (
                  <p className="text-sm text-muted">The template’s text as it is now is sent. Later changes to it do not affect this broadcast.</p>
                ) : (
                  <MessageFields
                    channel={channel}
                    subject={subject}
                    body={body}
                    fields={sharedFields(templates.data ?? [])}
                    onSubject={setSubject}
                    onBody={setBody}
                  />
                )}
              </div>
            </Card>
          </Form>
        </div>
        <div className="min-w-0 space-y-6">
          <AudienceCard channel={channel} filter={filter} />
          <Card title="Preview">
            <LivePreview channel={channel} category="marketing" subject={template ? (template.subject ?? '') : subject} body={template ? template.body : body} />
          </Card>
        </div>
      </div>
      {asking && (
        <Modal title={`Send “${name.trim()}”?`} onClose={() => setAsking(undefined)}>
          <Form submit={`Send to ${people(asking.reachable)}`} busy="Sending…" onCancel={() => setAsking(undefined)} onSubmit={send}>
            <p className="text-sm">
              This {channel === 'email' ? 'email' : 'text'} goes to <strong>{people(asking.reachable)}</strong> now. Messages that have gone out cannot be taken back.
            </p>
            {asking.total > asking.reachable && (
              <p className="text-sm text-muted">
                {people(asking.total)} match your choice; {asking.total - asking.reachable} of them will not get it.
              </p>
            )}
          </Form>
        </Modal>
      )}
    </>
  );
}

function AudienceCard({ channel, filter }: { channel: Channel; filter: AudienceFilter | undefined }) {
  const { orgId } = useStaff();
  const current = JSON.stringify({ channel, filter });
  const wanted = useDebounced(current, 400);
  const settled = JSON.parse(wanted) as { channel: Channel; filter?: AudienceFilter };
  const audience = useLoad<Audience>(settled.filter ? () => countAudience(orgId, settled.channel, settled.filter!) : null, [orgId, wanted]);
  const { data } = audience;
  const stale = audience.loading || current !== wanted;

  return (
    <Card title="Who gets it">
      <div aria-live="polite" aria-busy={stale} data-testid="audience" className="space-y-4">
        {!filter ? (
          <p className="text-sm text-muted">Correct the number of days to count.</p>
        ) : (
          <>
            <LoadError error={audience.error} onRetry={audience.reload} />
            {!data && !audience.error && <Loading label="Counting…" />}
            {data && (
              <div className={`space-y-4 ${stale ? 'opacity-50' : ''}`}>
                <p>
                  <span className="text-3xl font-semibold tabular-nums">{data.reachable.toLocaleString()}</span>{' '}
                  <span className="text-sm text-muted">
                    {data.total === 0 ? 'Nobody matches.' : `of ${people(data.total)} who match will get it`}
                  </span>
                </p>
                {data.skipped.length > 0 && (
                  <div>
                    <h3 className="mb-1 text-sm font-medium">Why the others will not</h3>
                    <Reasons reasons={data.skipped} />
                  </div>
                )}
                {data.sample.length > 0 && (
                  <p className="text-sm text-muted">
                    Among those who match: {data.sample.map((p) => p.name).join(', ')}
                    {data.total > data.sample.length ? ' and others' : ''}.
                  </p>
                )}
              </div>
            )}
          </>
        )}
        <Notice>A broadcast counts as marketing, whatever it says, so only people who agreed to news and offers get it.</Notice>
      </div>
    </Card>
  );
}
