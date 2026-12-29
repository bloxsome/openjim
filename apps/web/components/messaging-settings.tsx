'use client';

import { useState } from 'react';
import { api, failure, type MessagingProviderInfo, type MessagingSettings } from '@/lib/api';
import { text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Badge, Card, ErrorNote, Field, Form, Loading, Notice, Switch, Textarea } from '@/app/ui';
import type { Channel } from './messages';
import { ProviderForm } from './provider-form';

const words = {
  email: { title: 'Email', through: 'Send email through', submit: 'Save email provider', saved: 'Email provider saved.', many: 'email' },
  sms: { title: 'Texts', through: 'Send texts through', submit: 'Save text provider', saved: 'Text provider saved.', many: 'texts' },
} as const;

export function MessagingCard() {
  const { orgId, can } = useStaff();
  const allowed = can('message.manage');
  const settings = useLoad<MessagingSettings>(allowed ? () => api.GET('/v1/orgs/{orgId}/messaging', { params: { path: { orgId } } }) : null, [orgId, allowed]);
  const providers = useLoad<MessagingProviderInfo[]>(
    allowed ? () => api.GET('/v1/orgs/{orgId}/messaging/providers', { params: { path: { orgId } } }) : null,
    [orgId, allowed],
  );
  if (!allowed) return null;

  return (
    <Card title="Email and texts">
      <ErrorNote>{settings.error ?? providers.error}</ErrorNote>
      {(!settings.data || !providers.data) && !settings.error && !providers.error && <Loading />}
      {settings.data && providers.data && (
        <div className="space-y-8">
          <InboxSettings settings={settings.data} onSaved={settings.set} />
          <SenderForm settings={settings.data} onSaved={settings.set} />
          {(['email', 'sms'] as const).map((channel) => (
            <ChannelProvider
              key={channel}
              channel={channel}
              settings={settings.data!}
              providers={providers.data!.filter((p) => p.channel === channel)}
              onSaved={(next) => {
                settings.set(next);
                providers.reload();
              }}
            />
          ))}
        </div>
      )}
    </Card>
  );
}

/** What reaches the inbox. */
function InboxSettings({ settings, onSaved }: { settings: MessagingSettings; onSaved: (settings: MessagingSettings) => void }) {
  const { orgId } = useStaff();
  const [saved, setSaved] = useState(false);
  const save = async (body: { memberMessages: boolean } | { emailReplyDomain: string | null }) => {
    const result = await api.PATCH('/v1/orgs/{orgId}/messaging', { params: { path: { orgId } }, body });
    const problem = failure(result, 'Could not save this');
    if (problem) return problem;
    onSaved(result.data!);
  };
  return (
    <section aria-label="Inbox" className="space-y-4 border-b border-border pb-6">
      <h3 className="font-semibold">Inbox</h3>
      <Switch
        label="Members can write to you in the app"
        hint="And on the member page. Turn it on once somebody reads the inbox every day: a message nobody answers is worse than no way to write."
        checked={settings.memberMessages}
        onChange={(memberMessages) => save({ memberMessages })}
      />
      <p className="text-sm text-muted">
        {settings.emailRepliesToInbox
          ? 'When someone answers an email that staff wrote to them, the answer comes into the inbox.'
          : `When someone answers an email that staff wrote to them, the answer goes to ${settings.replyTo ?? 'the reply-to address below'}, not into the inbox.`}
      </p>
      {settings.email.provider !== null && (
        <Form
          submit="Save domain"
          onSubmit={async (form) => {
            setSaved(false);
            const problem = await save({ emailReplyDomain: text(form, 'emailReplyDomain') ?? null });
            if (problem) return problem;
            setSaved(true);
          }}
        >
          <Field
            label="Domain for answers (optional)"
            name="emailReplyDomain"
            maxLength={200}
            placeholder="replies.yourgym.com"
            defaultValue={settings.emailReplyDomain ?? ''}
            hint="A domain whose email your own email account receives, used for nothing else. With it, answers come into the inbox."
          />
          {saved && (
            <p role="status" className="text-sm font-medium text-success">
              Domain saved.
            </p>
          )}
        </Form>
      )}
    </section>
  );
}

function SenderForm({ settings, onSaved }: { settings: MessagingSettings; onSaved: (settings: MessagingSettings) => void }) {
  const { org, orgId } = useStaff();
  const [saved, setSaved] = useState(false);
  return (
    <Form
      submit="Save sender details"
      onSubmit={async (form) => {
        setSaved(false);
        const countryCode = (text(form, 'countryCode') ?? '').replace(/^\+/, '');
        if (!/^[1-9]\d{0,2}$/.test(countryCode)) return 'The country code is 1 to 3 digits, such as 1 or 44.';
        const result = await api.PATCH('/v1/orgs/{orgId}/messaging', {
          params: { path: { orgId } },
          body: {
            senderName: text(form, 'senderName') ?? null,
            emailFrom: text(form, 'emailFrom') ?? null,
            replyTo: text(form, 'replyTo') ?? null,
            postalAddress: text(form, 'postalAddress') ?? null,
            quietStart: String(form.get('quietStart')),
            quietEnd: String(form.get('quietEnd')),
            countryCode,
          },
        });
        const message = failure(result, 'Could not save the sender details');
        if (message) return message;
        onSaved(result.data!);
        setSaved(true);
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Sender name (optional)"
          name="senderName"
          maxLength={80}
          defaultValue={settings.senderName ?? ''}
          placeholder={org.name}
          hint="Shown as who the email is from. The gym’s name when empty."
        />
        <Field
          label="From address"
          name="emailFrom"
          type="email"
          maxLength={254}
          defaultValue={settings.emailFrom ?? ''}
          hint="Used once your gym’s own email account is connected below, and needed for it. The shared sender has its own address."
        />
        <Field
          label="Reply-to address (optional)"
          name="replyTo"
          type="email"
          maxLength={254}
          defaultValue={settings.replyTo ?? ''}
          hint={settings.emailRepliesToInbox ? 'Where answers to automatic emails go. Answers to what staff write come into the inbox.' : 'Where answers to your emails go.'}
        />
        <Field
          label="Default country code"
          name="countryCode"
          required
          inputMode="tel"
          maxLength={4}
          defaultValue={settings.countryCode}
          hint="For phone numbers written without one: 1 for the US and Canada, 44 for the UK."
        />
      </div>
      <Textarea
        label="Postal address"
        name="postalAddress"
        rows={3}
        maxLength={300}
        defaultValue={settings.postalAddress ?? ''}
        hint="Printed at the end of your emails. Marketing email cannot be sent without it."
      />
      <fieldset>
        <legend className="text-sm font-medium">Quiet hours for texts</legend>
        <p className="mt-1 text-xs text-muted">
          Texts wait until quiet hours are over, in the time zone of your first location. Waitlist and canceled-class texts go at once. Set both to the same time
          for no quiet hours.
        </p>
        <div className="mt-2 grid max-w-sm grid-cols-2 gap-4">
          <Field label="Quiet from" name="quietStart" type="time" required defaultValue={settings.quietStart} />
          <Field label="Quiet until" name="quietEnd" type="time" required defaultValue={settings.quietEnd} />
        </div>
      </fieldset>
      {saved && (
        <p role="status" className="text-sm font-medium text-success">
          Sender details saved.
        </p>
      )}
    </Form>
  );
}

/** What stands in the way of sending, in words. */
function missing(channel: Channel, settings: MessagingSettings): string | null {
  const { provider, ready, marketingDetail } = settings[channel];
  if (ready) return marketingDetail && `${marketingDetail}.`;
  if (provider === null) return `This server has no shared sender for ${words[channel].many}. Connect your gym’s own account.`;
  if (channel === 'email' && !settings.emailFrom) return 'Your own email account needs a “From address” above.';
  return `“${provider}” is no longer installed on this server. Choose another.`;
}

/** Whose account sends one channel. */
function ChannelProvider({
  channel,
  settings,
  providers,
  onSaved,
}: {
  channel: Channel;
  settings: MessagingSettings;
  providers: MessagingProviderInfo[];
  onSaved: (settings: MessagingSettings) => void;
}) {
  const { orgId, membership } = useStaff();
  const { title, through, submit, saved: savedText } = words[channel];
  const { provider: active, ready, marketingReady } = settings[channel];
  const current = providers.find((p) => p.id === active);
  const reports = channel === 'email' ? 'bounces and spam reports' : 'delivery reports and STOP replies';
  const problem = missing(channel, settings);

  return (
    <section aria-label={title} className="border-t border-border pt-6">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">{title}</h3>
        {ready ? <Badge tone="good">Ready</Badge> : <Badge tone="bad">Not ready</Badge>}
        {marketingReady ? <Badge tone="good">Marketing ready</Badge> : <Badge tone="warn">Marketing not ready</Badge>}
      </div>
      {problem && (
        <div className="mb-4">
          <Notice tone="warning">{problem}</Notice>
        </div>
      )}
      {channel === 'email' && !membership.role.isOwner ? (
        <Notice>
          {current && `Email goes through ${current.displayName}. `}Only an owner can change the email account, because links to sign in go through it.
        </Notice>
      ) : (
        <ProviderForm
          providers={providers}
          active={active}
          label={through}
          hint="The shared sender belongs to whoever runs this server. With your own account, messages come from your address or number."
          none="Server’s shared sender"
          submit={submit}
          savedText={savedText}
          webhook={{ carries: reports, gives: () => 'If you get a signing secret for it there, enter it below.', testId: `webhook-url-${channel}` }}
          save={async (body) => {
            const result = await api.PUT('/v1/orgs/{orgId}/messaging/providers/{channel}', { params: { path: { orgId, channel } }, body });
            const message = failure(result, 'Could not change the provider');
            if (message) return message;
            onSaved(result.data!);
          }}
        >
          {() => (
            <>
              {active?.startsWith('fake-') && <Notice tone="warning">The fake provider is for development only. Nothing it “sends” reaches anyone.</Notice>}
              {current && !current.connected && (
                <Notice tone="warning">{current.displayName} is selected but has no keys stored, so nothing can be sent yet. Enter the keys above.</Notice>
              )}
            </>
          )}
        </ProviderForm>
      )}
    </section>
  );
}
