'use client';

import { useState } from 'react';
import { api, failure, newRequestId, type Message, type MessageTemplate, type Person, type PersonMessaging } from '@/lib/api';
import { text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Badge, Button, Card, ErrorNote, Field, Form, Loading, Modal, Select, Switch, Textarea } from '@/app/ui';
import { blockReason, channelLabels, LivePreview, MessageLog, SendOutcome, type Channel } from './messages';
import { isOneOf } from './options';

export function MessagesTab({ person, startComposing = false }: { person: Person; startComposing?: boolean }) {
  const { orgId, can } = useStaff();
  const path = { orgId, personId: person.id };
  const manage = can('people.manage');
  const [composing, setComposing] = useState(startComposing);
  const [refresh, setRefresh] = useState(0);
  const messaging = useLoad<PersonMessaging>(() => api.GET('/v1/orgs/{orgId}/people/{personId}/messaging', { params: { path } }), [orgId, person.id, refresh]);
  const { data } = messaging;

  const save = (body: { marketingEmail?: boolean; marketingSms?: boolean; serviceSms?: boolean }) => async () => {
    const result = await api.PATCH('/v1/orgs/{orgId}/people/{personId}/messaging', { params: { path }, body });
    const message = failure(result, 'Could not save this');
    if (message) return message;
    messaging.set(result.data!);
  };

  return (
    <div className="space-y-6">
      <Card
        title="What they receive"
        actions={
          can('message.send') && (
            <Button small onClick={() => setComposing(true)}>
              Send message
            </Button>
          )
        }
      >
        <ErrorNote>{messaging.error}</ErrorNote>
        {!data && !messaging.error && <Loading />}
        {data && (
          <div className="space-y-4">
            <Switch
              label="Texts about bookings and payments"
              hint="On unless they ask for no texts. Email about their own bookings and payments always goes."
              checked={data.serviceSms}
              disabled={!manage}
              onChange={save({ serviceSms: !data.serviceSms })}
            />
            <div className="space-y-4 border-t border-border pt-4">
              <p className="text-sm text-muted">
                Switch marketing on only when {person.firstName} has told you they want it. OpenJim records that you did, and when.
              </p>
              <Switch label="Marketing by email" checked={data.marketingEmail} disabled={!manage} onChange={save({ marketingEmail: !data.marketingEmail })} />
              <Switch label="Marketing by text" checked={data.marketingSms} disabled={!manage} onChange={save({ marketingSms: !data.marketingSms })} />
            </div>
            {data.blocked.length > 0 && (
              <div className="border-t border-border pt-4">
                <h3 className="text-sm font-semibold">Blocked addresses</h3>
                <p className="mt-1 text-sm text-muted">Nothing is sent to these. If the address is wrong, correct it on the profile.</p>
                <ul aria-label="Blocked addresses" className="mt-2 space-y-2 text-sm">
                  {data.blocked.map((b) => (
                    <li key={`${b.channel}:${b.address}`}>
                      <span className="font-medium break-all">{b.address}</span> <Badge tone="bad">{channelLabels[b.channel]} blocked</Badge>
                      <span className="block text-muted">{blockReason(b.reason)}.</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </Card>

      {can('message.read') && (
        <Card title="Message history">
          <MessageLog personId={person.id} refresh={refresh} empty="Everything the gym sends to this person is listed here." />
        </Card>
      )}

      {composing && (
        <Modal title={`Send ${person.firstName} a message`} onClose={() => setComposing(false)} wide>
          <Composer person={person} onChanged={() => setRefresh((n) => n + 1)} onClose={() => setComposing(false)} />
        </Modal>
      )}
    </div>
  );
}

export function Composer({ person, onChanged, onClose }: { person: Pick<Person, 'id' | 'firstName' | 'email' | 'phone'>; onChanged: () => void; onClose: () => void }) {
  const { orgId, can } = useStaff();
  // One id per message: pressing Send again after a lost answer repeats the request, not the message.
  const [requestId, setRequestId] = useState(newRequestId);
  const [sent, setSent] = useState<Message>();
  const [channel, setChannel] = useState<Channel>(person.email || !person.phone ? 'email' : 'sms');
  const [templateId, setTemplateId] = useState('');
  const readable = can('message.read');
  const templates = useLoad<MessageTemplate[]>(
    readable ? () => api.GET('/v1/orgs/{orgId}/message-templates', { params: { path: { orgId } } }) : null,
    [orgId, readable],
  );
  const own = (templates.data ?? []).filter((t) => t.key === null && t.channel === channel);
  const template = own.find((t) => t.id === templateId);

  if (sent) {
    return (
      <div className="space-y-4">
        <SendOutcome key={sent.id} message={sent} onSettled={onChanged} />
        <div className="flex flex-wrap gap-2">
          <Button onClick={onClose}>Done</Button>
          <Button
            variant="secondary"
            onClick={() => {
              setRequestId(newRequestId());
              setTemplateId('');
              setSent(undefined);
            }}
          >
            Write another
          </Button>
        </div>
      </div>
    );
  }

  const address = channel === 'email' ? person.email : person.phone;
  return (
    <Form
      submit="Send"
      busy="Sending…"
      onCancel={onClose}
      onSubmit={async (form) => {
        const subject = text(form, 'subject');
        const body = String(form.get('body') ?? '');
        if (!template && body.trim() === '') return 'Write the message.';
        if (!template && channel === 'email' && !subject) return 'Write a subject.';
        const result = await api.POST('/v1/orgs/{orgId}/people/{personId}/messages', {
          params: { path: { orgId, personId: person.id } },
          body: template
            ? { requestId, templateId: template.id! }
            : { requestId, message: { channel, body, ...(channel === 'email' ? { subject } : {}) } },
        });
        const message = failure(result, 'Could not send the message');
        if (message) return message;
        setSent(result.data);
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Select
          label="Send by"
          value={channel}
          onChange={(event) => {
            if (!isOneOf(['email', 'sms'], event.target.value)) return;
            setChannel(event.target.value);
            setTemplateId('');
          }}
          hint={address ? `To ${address}` : `No ${channel === 'email' ? 'email address' : 'phone number'} on the profile`}
        >
          <option value="email">Email</option>
          <option value="sms">Text</option>
        </Select>
        <Select
          label="Message to send"
          value={templateId}
          onChange={(event) => setTemplateId(event.target.value)}
          hint={readable && templates.data && own.length === 0 ? `Your gym has no ${channel === 'email' ? 'email' : 'text'} templates yet.` : undefined}
        >
          <option value="">Write a message</option>
          {own.map((t) => (
            <option key={t.id} value={t.id!}>
              {t.name}
            </option>
          ))}
        </Select>
      </div>
      <ErrorNote>{templates.error}</ErrorNote>
      {template ? (
        <>
          {template.category === 'marketing' && (
            <p className="text-sm text-muted">This is a marketing template: it goes out only if {person.firstName} has agreed to marketing by {channel === 'email' ? 'email' : 'text'}.</p>
          )}
          <LivePreview channel={template.channel} category={template.category} subject={template.subject ?? ''} body={template.body} />
        </>
      ) : (
        <>
          {channel === 'email' && <Field label="Subject" name="subject" required maxLength={250} autoComplete="off" />}
          <Textarea
            label="Message"
            name="body"
            required
            rows={channel === 'email' ? 8 : 4}
            maxLength={channel === 'email' ? 20000 : 1000}
            hint={
              channel === 'email'
                ? 'You can use **bold**, [Label](https://…) for a link, and {{person.firstName}} for the first name. For something about this person, not for news or offers.'
                : 'Up to 1,000 characters. For something about this person, not for news or offers.'
            }
          />
        </>
      )}
    </Form>
  );
}
