'use client';

import Link from 'next/link';
import { channelLabels, templateRef } from '@/components/messages';
import { api, failure, type MessageTemplate } from '@/lib/api';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Badge, Card, EmptyState, ErrorNote, LinkButton, Loading, Switch } from '../../../ui';

/** Built-in templates by the first part of their key; one this page does not know yet lands under "Other". */
const GROUPS = [
  { title: 'Invites', prefixes: ['staff', 'person'] },
  { title: 'Billing', prefixes: ['billing', 'retail', 'hold'] },
  { title: 'Classes', prefixes: ['booking'] },
  { title: 'Appointments', prefixes: ['appointment'] },
  { title: 'Coaches', prefixes: ['coach', 'cover', 'time_off'] },
  { title: 'Leads', prefixes: ['lead'] },
  { title: 'Waivers', prefixes: ['document'] },
];
const groupOf = (t: MessageTemplate) => GROUPS.find((g) => g.prefixes.includes(t.key!.split('.')[0]!))?.title ?? 'Other';

export default function TemplatesPage() {
  const { orgId, can } = useStaff();
  const manage = can('message.manage');
  const templates = useLoad<MessageTemplate[]>(() => api.GET('/v1/orgs/{orgId}/message-templates', { params: { path: { orgId } } }), [orgId]);
  const { data } = templates;

  if (templates.error) return <ErrorNote>{templates.error}</ErrorNote>;
  if (!data) return <Loading />;
  const own = data.filter((t) => t.key === null);
  // The email, the text and the notification about one thing stand together.
  const subjects = [...new Set(data.map((t) => t.key?.replace(/_(sms|push)$/, '')))];
  const placeOf = (t: MessageTemplate) => subjects.indexOf(t.key!.replace(/_(sms|push)$/, ''));
  const builtIn = data.filter((t) => t.key !== null).sort((a, b) => placeOf(a) - placeOf(b));

  async function setEnabled(template: MessageTemplate, enabled: boolean) {
    const result = await api.PATCH('/v1/orgs/{orgId}/message-templates/{template}', {
      params: { path: { orgId, template: templateRef(template) } },
      body: { enabled },
    });
    const message = failure(result, 'Could not change this');
    if (message) return message;
    templates.set(data!.map((t) => (t === template ? result.data! : t)));
  }

  return (
    <div className="space-y-6">
      <Card
        title="Your templates"
        actions={
          manage &&
          own.length > 0 && (
            <LinkButton small variant="primary" href="/messages/templates/new">
              New template
            </LinkButton>
          )
        }
      >
        {own.length === 0 ? (
          <EmptyState
            title="No templates of your own yet"
            action={
              manage && (
                <LinkButton variant="primary" href="/messages/templates/new">
                  New template
                </LinkButton>
              )
            }
          >
            Write a message once, then send it to one person, in a broadcast or from an automation.
          </EmptyState>
        ) : (
          <ul aria-label="Your templates" className="divide-y divide-border">
            {own.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-2 py-3 text-sm">
                <TemplateLink template={t} />
                <Badge>{channelLabels[t.channel]}</Badge>
                {t.category === 'marketing' && <Badge tone="info">Marketing</Badge>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Built-in messages">
        <p className="mb-4 text-sm text-muted">OpenJim sends these by itself when something happens. You can change the wording or switch most of them off.</p>
        <div className="space-y-6">
          {[...GROUPS.map((g) => g.title), 'Other'].map((title) => {
            const items = builtIn.filter((t) => groupOf(t) === title);
            if (items.length === 0) return null;
            return (
              <section key={title}>
                <h3 className="text-sm font-semibold">{title}</h3>
                <ul aria-label={title} className="divide-y divide-border">
                  {items.map((t) => (
                    <li key={t.key} className="grid gap-2 py-3 text-sm sm:grid-cols-[1fr_11rem] sm:gap-6">
                      <div className="min-w-0">
                        <span className="flex flex-wrap items-center gap-2">
                          <TemplateLink template={t} />
                          <Badge>{channelLabels[t.channel]}</Badge>
                          {t.customized && <Badge tone="info">Changed</Badge>}
                        </span>
                        <p className="mt-1 text-muted">{t.description}</p>
                      </div>
                      {t.locked ? (
                        <p className="text-xs text-muted">Always on: people could not get in without it.</p>
                      ) : (
                        <Switch label={`Send “${t.name}”`} hideLabel checked={t.enabled} disabled={!manage} onChange={(enabled) => setEnabled(t, enabled)} />
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      </Card>
    </div>
  );
}

const TemplateLink = ({ template }: { template: MessageTemplate }) => (
  <Link href={`/messages/templates/${encodeURIComponent(templateRef(template))}`} className="font-medium text-brand-ink underline">
    {template.name}
  </Link>
);
