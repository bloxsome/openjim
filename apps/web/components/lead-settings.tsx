'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { api, failure, type ClassType, type LeadSettings } from '@/lib/api';
import { text, wholeNumber } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Card, Checkbox, CopyLine, Field, Form, LoadError, Loading, Select, Switch, Textarea } from '@/app/ui';
import { oneOf } from './choice';
import { useStaffList } from './lead-owners';

type Trial = NonNullable<LeadSettings['trial']>;
const DEFAULT_TRIAL: Trial = { classes: 1, days: 14, classTypeIds: null };

const MODES = ['off', 'optional', 'required'] as const;
const modes = (
  <>
    <option value="off">Do not ask</option>
    <option value="optional">Optional</option>
    <option value="required">Required</option>
  </>
);

type Save = (body: Partial<LeadSettings>) => Promise<string | undefined>;

/** The public enquiry form, who hears of an enquiry, and free trials. */
export function LeadSettingsCard() {
  const { org, orgId, can } = useStaff();
  const allowed = can('org.update');
  const path = { orgId };
  const [origin, setOrigin] = useState('');
  useEffect(() => setOrigin(window.location.origin), []);
  const [saved, setSaved] = useState<'form' | 'trial'>();
  const settings = useLoad<LeadSettings>(allowed ? () => api.GET('/v1/orgs/{orgId}/lead-settings', { params: { path } }) : null, [orgId, allowed]);
  const classTypes = useLoad<ClassType[]>(allowed ? () => api.GET('/v1/orgs/{orgId}/class-types', { params: { path } }) : null, [orgId, allowed]);
  const staff = useStaffList();
  if (!allowed) return null;
  const { data } = settings;

  const save: Save = async (body) => {
    setSaved(undefined);
    const result = await api.PATCH('/v1/orgs/{orgId}/lead-settings', { params: { path }, body });
    const message = failure(result, 'Could not save this');
    if (message) return message;
    settings.set(result.data!);
  };
  const confirmation = (part: typeof saved, words: string) =>
    saved === part && (
      <p role="status" className="text-sm font-medium text-success">
        {words}
      </p>
    );

  return (
    <Card title="Enquiries and free trials" id="leads">
      <LoadError error={settings.error} onRetry={settings.reload} />
      {!data && !settings.error && <Loading />}
      {data && (
        <div className="space-y-6">
          <Switch
            label="Public enquiry form"
            hint="People who are interested leave their details, and you find them under Leads."
            checked={data.formEnabled}
            onChange={() => save({ formEnabled: !data.formEnabled })}
          />
          {data.formEnabled && (
            <>
              <div>
                <h3 className="text-sm font-medium">Link to the form</h3>
                <p className="mt-1 mb-2 text-sm text-muted">Add ?utm_source=instagram or similar to a link, and leads from it show where they came from.</p>
                <CopyLine value={`${origin}/join/${org.slug}/enquire`} testId="enquiry-link" copyLabel="Copy link" />
              </div>
              <EnquiryForm settings={data} staff={staff} save={save} onSaved={() => setSaved('form')}>
                {confirmation('form', 'Form saved.')}
              </EnquiryForm>
              {data.embedOrigins.length > 0 && (
                <div>
                  <h3 className="text-sm font-medium">Show the form on your website</h3>
                  <p className="mt-1 mb-2 text-sm text-muted">Paste this where the form should appear.</p>
                  <CopyLine value={`<script async src="${origin}/embed.js" data-gym="${org.slug}"></script>`} testId="embed-code" copyLabel="Copy code" />
                </div>
              )}
              <p className="text-sm text-muted">
                Leads get a reply by email. You can change it under{' '}
                <Link href="/messages" className="text-brand-ink underline">
                  Messages
                </Link>
                , and set up automatic follow-ups there.
              </p>
            </>
          )}

          <div className="space-y-4 border-t border-border pt-6">
            <Switch
              label="Free trials"
              hint="New leads can book their first classes for free, through a link sent to their email. Everyone gets one trial."
              checked={data.trial !== null}
              onChange={() => save({ trial: data.trial ? null : DEFAULT_TRIAL })}
            />
            {data.trial && <TrialForm key={JSON.stringify(data.trial)} trial={data.trial} classTypes={classTypes.data ?? []} save={save} onSaved={() => setSaved('trial')} />}
            {confirmation('trial', 'Trial saved.')}
          </div>
        </div>
      )}
    </Card>
  );
}

function TrialForm({ trial, classTypes, save, onSaved }: { trial: NonNullable<LeadSettings['trial']>; classTypes: ClassType[]; save: Save; onSaved: () => void }) {
  return (
    <Form
      submit="Save trial"
      onSubmit={async (form) => {
        const [classes, days] = [wholeNumber(form, 'classes'), wholeNumber(form, 'days')];
        if (!classes || !days) return 'Enter whole numbers.';
        const chosen = form.getAll('classType').map(String);
        const message = await save({ trial: { classes, days, classTypeIds: chosen.length ? chosen : null } });
        if (message) return message;
        onSaved();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Number of classes" name="classes" type="number" min={1} max={20} required defaultValue={trial.classes} />
        <Field label="Days to use them" name="days" type="number" min={1} max={90} required defaultValue={trial.days} hint="Counted from the first booking" />
      </div>
      {classTypes.length > 0 && (
        <fieldset>
          <legend className="text-sm font-medium">Only these classes</legend>
          <p className="mb-2 text-xs text-muted">Choose none to allow every class.</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {classTypes
              .filter((t) => t.active || trial.classTypeIds?.includes(t.id))
              .map((t) => (
                <Checkbox key={t.id} name="classType" value={t.id} label={t.name} defaultChecked={trial.classTypeIds?.includes(t.id) ?? false} />
              ))}
          </div>
        </fieldset>
      )}
    </Form>
  );
}

/** What the public form asks, who hears of an enquiry, and which websites may show it. */
function EnquiryForm({
  settings,
  staff,
  save,
  onSaved,
  children,
}: {
  settings: LeadSettings;
  staff: Array<{ id: string; name: string }>;
  save: Save;
  onSaved: () => void;
  children: ReactNode;
}) {
  return (
    <Form
      submit="Save form"
      className="space-y-4 border-t border-border pt-4"
      onSubmit={async (form) => {
        const message = await save({
          phoneField: oneOf(MODES, form.get('phoneField')) ?? settings.phoneField,
          messageField: oneOf(MODES, form.get('messageField')) ?? settings.messageField,
          embedOrigins: (text(form, 'embedOrigins') ?? '').split(/\s+/).filter(Boolean),
          ...(staff.length ? { notifyUserIds: form.getAll('notify').map(String) } : {}),
        });
        if (message) return message;
        onSaved();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Select label="Phone number" name="phoneField" defaultValue={settings.phoneField}>
          {modes}
        </Select>
        <Select label="Message" name="messageField" defaultValue={settings.messageField}>
          {modes}
        </Select>
      </div>
      {staff.length > 0 && (
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Email these people about every enquiry</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {staff.map((s) => (
              <Checkbox key={s.id} name="notify" value={s.id} label={s.name} defaultChecked={settings.notifyUserIds.includes(s.id)} />
            ))}
          </div>
        </fieldset>
      )}
      <Textarea
        key={settings.embedOrigins.join()}
        label="Your websites (optional)"
        name="embedOrigins"
        rows={2}
        defaultValue={settings.embedOrigins.join('\n')}
        placeholder="https://www.example.com"
        hint="One per line. Only these sites can show the form on their own pages."
      />
      {children}
    </Form>
  );
}
