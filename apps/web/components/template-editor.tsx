'use client';

import { MERGE_FIELDS } from '@openjim/contracts/messages';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { api, failure, type Message, type MessageTemplate } from '@/lib/api';
import { text } from '@/lib/format';
import { useUnsavedWarning } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Card, Field, Form, Select, Textarea } from '@/app/ui';
import { channelLabels, LivePreview, SendOutcome, templateRef, type AnyChannel, type Channel, type MessageText } from './messages';
import { isKeyOf, isOneOf } from './options';

type Category = MessageTemplate['category'];

const LEAVE = 'Leave without saving? Your changes to this template will be lost.';

/** Write a new template, or change a built-in one or one of the gym's own. */
export function TemplateEditor({
  template,
  fields,
  onSaved,
  onDeleted,
}: {
  template?: MessageTemplate;
  fields: string[];
  onSaved: (template: MessageTemplate) => void;
  onDeleted?: () => void;
}) {
  const { orgId, can } = useStaff();
  const manage = can('message.manage');
  const own = !template || template.key === null;
  const [newChannel, setNewChannel] = useState<Channel>('email');
  const channel = template?.channel ?? newChannel;
  const [category, setCategory] = useState<Category>(template?.category ?? 'transactional');
  const stored = { name: template?.name ?? '', subject: template?.subject ?? '', body: template?.body ?? '' };
  const [name, setName] = useState(stored.name);
  const [subject, setSubject] = useState(stored.subject);
  const [body, setBody] = useState(stored.body);
  const [saved, setSaved] = useState<string>();
  const [created, setCreated] = useState(false);
  const dirty = !created && (name !== stored.name || (channel !== 'sms' && subject !== stored.subject) || body !== stored.body);
  useUnsavedWarning(manage && dirty, LEAVE);

  function show(t: MessageTemplate) {
    setName(t.name);
    setSubject(t.subject ?? '');
    setBody(t.body);
  }

  async function save() {
    setSaved(undefined);
    if (body.trim() === '') return 'Write the message.';
    if (channel !== 'sms' && subject.trim() === '') return channel === 'push' ? 'Write a title.' : 'Write a subject.';
    const content = { body, ...(channel !== 'sms' ? { subject: subject.trim() } : {}), ...(own ? { name: name.trim() } : {}) };
    const result = template
      ? await api.PATCH('/v1/orgs/{orgId}/message-templates/{template}', { params: { path: { orgId, template: templateRef(template) } }, body: content })
      : await api.POST('/v1/orgs/{orgId}/message-templates', { params: { path: { orgId } }, body: { ...content, name: name.trim(), channel: newChannel, category } });
    const message = failure(result, 'Could not save the template');
    if (message) return message;
    if (template) show(result.data!);
    else setCreated(true);
    setSaved('Template saved.');
    onSaved(result.data!);
  }

  async function restore() {
    setSaved(undefined);
    const key = template!.key!;
    const result = await api.DELETE('/v1/orgs/{orgId}/message-templates/{template}', { params: { path: { orgId, template: key } } });
    const message = failure(result, 'Could not restore the original');
    if (message) return message;
    const list = await api.GET('/v1/orgs/{orgId}/message-templates', { params: { path: { orgId } } });
    const original = list.data?.find((t) => t.key === key);
    if (!original) return 'The original is back, but it could not be loaded. Reload the page to see it.';
    show(original);
    setSaved('Original wording restored.');
    onSaved(original);
  }

  const content = { channel, category, subject, body, templateKey: template?.key ?? undefined };
  return (
    <>
      <p className="mb-3 text-sm">
        <Link href="/messages/templates" className="text-brand-ink underline">
          ← Templates
        </Link>
      </p>
      <TemplateHeading template={template} />

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <div className="min-w-0 space-y-6">
          {manage ? (
            <Card title="Text">
              <Form submit={template ? 'Save template' : 'Create template'} onSubmit={save}>
                {!template && (
                  <>
                    <Select label="Channel" value={channel} onChange={(event) => isOneOf(['email', 'sms'], event.target.value) && setNewChannel(event.target.value)} hint="Cannot be changed later.">
                      <option value="email">Email</option>
                      <option value="sms">Text</option>
                    </Select>
                    <CategoryChoice value={category} onChange={setCategory} />
                  </>
                )}
                {own && (
                  <Field
                    label="Template name"
                    required
                    maxLength={120}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    hint="Only staff see this."
                    autoComplete="off"
                  />
                )}
                <MessageFields channel={channel} subject={subject} body={body} fields={fields} onSubject={setSubject} onBody={setBody} />
                {saved && !dirty && (
                  <p role="status" className="text-sm font-medium text-success">
                    {saved}
                  </p>
                )}
              </Form>
              {template && <DeleteOrRestore template={template} onDeleted={onDeleted} onRestore={restore} />}
            </Card>
          ) : (
            <TextAsItIs channel={channel} subject={subject} body={body} />
          )}
        </div>

        <div className="min-w-0 space-y-6">
          <Card title="Preview">
            <LivePreview {...content} />
          </Card>
          {manage && channel !== 'push' && <TestCard {...content} channel={channel} />}
        </div>
      </div>
    </>
  );
}

/** The name of the template and, once it exists, what kind it is. */
function TemplateHeading({ template }: { template: MessageTemplate | undefined }) {
  const own = template?.key === null;
  return (
    <div className="mb-4">
      <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold">
        {template?.name ?? 'New template'}
        {template && <Badge>{channelLabels[template.channel]}</Badge>}
        {template && own && <Badge tone={template.category === 'marketing' ? 'info' : 'neutral'}>{template.category === 'marketing' ? 'Marketing' : 'Service'}</Badge>}
        {template?.customized && <Badge tone="info">Changed</Badge>}
        {template && !own && !template.enabled && <Badge tone="warn">Switched off</Badge>}
      </h2>
      {template?.description && <p className="mt-1 text-sm text-muted">When it goes out: {template.description}</p>}
    </div>
  );
}

/** The way back: one of the gym's own templates can be deleted, a built-in one that was changed can get its original wording again. */
function DeleteOrRestore({
  template,
  onDeleted,
  onRestore,
}: {
  template: MessageTemplate;
  onDeleted: (() => void) | undefined;
  onRestore: () => Promise<string | undefined>;
}) {
  const { orgId } = useStaff();
  const own = template.key === null;
  if (!own && !template.customized) return null;
  return (
    <div className="mt-4 border-t border-border pt-4">
      {own ? (
        <ActionButton
          variant="danger"
          confirm={{ title: `Delete “${template.name}”?`, body: 'Messages already sent stay in the log. This cannot be undone.', action: 'Delete template' }}
          onAction={async () => {
            const result = await api.DELETE('/v1/orgs/{orgId}/message-templates/{template}', {
              params: { path: { orgId, template: templateRef(template) } },
            });
            const message = failure(result, 'Could not delete the template');
            if (message) return message;
            onDeleted?.();
          }}
        >
          Delete template
        </ActionButton>
      ) : (
        <ActionButton
          variant="danger"
          confirm={{ title: 'Restore the original wording?', body: 'Your gym’s wording is thrown away. This cannot be undone.', action: 'Restore original' }}
          onAction={onRestore}
        >
          Restore original
        </ActionButton>
      )}
    </div>
  );
}

/** The text for staff whose role does not let them change it. */
function TextAsItIs({ channel, subject, body }: { channel: AnyChannel; subject: string; body: string }) {
  return (
    <Card title="Text">
      <div className="space-y-3 text-sm">
        {channel !== 'sms' && (
          <p>
            <span className="text-muted">{channel === 'push' ? 'Title' : 'Subject'}:</span> {subject}
          </p>
        )}
        <div className="rounded-md border border-border bg-background p-3 break-words whitespace-pre-wrap">{body}</div>
        <p className="text-muted">Your role does not let you change templates.</p>
      </div>
    </Card>
  );
}

function CategoryChoice({ value, onChange }: { value: Category; onChange: (value: Category) => void }) {
  const options: Array<{ id: Category; label: string; hint: string }> = [
    { id: 'transactional', label: 'Service message', hint: 'About the person’s own bookings, payments or membership.' },
    { id: 'marketing', label: 'Marketing', hint: 'News, offers and events. Goes only to people who agreed to get marketing.' },
  ];
  return (
    <fieldset>
      <legend className="text-sm font-medium">Kind of message</legend>
      <div className="mt-1 space-y-2">
        {options.map((option) => (
          <label key={option.id} className="flex items-start gap-2 rounded-md border border-border p-2 text-sm">
            <input
              type="radio"
              name="category"
              value={option.id}
              checked={value === option.id}
              onChange={() => onChange(option.id)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-(--oj-brand)"
            />
            <span>
              <span className="font-medium">{option.label}</span>
              <span className="block text-xs text-muted">{option.hint}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Subject and message, with buttons that insert a merge field where the cursor is. */
export function MessageFields({
  channel,
  subject,
  body,
  fields,
  onSubject,
  onBody,
}: {
  channel: AnyChannel;
  subject: string;
  body: string;
  fields: string[];
  onSubject: (subject: string) => void;
  onBody: (body: string) => void;
}) {
  const subjectInput = useRef<HTMLInputElement>(null);
  const bodyInput = useRef<HTMLTextAreaElement>(null);
  // Merge fields go where the cursor was last: the subject or the message.
  const lastFocused = useRef<'subject' | 'body'>('body');

  function insert(field: string) {
    const inSubject = channel !== 'sms' && lastFocused.current === 'subject';
    const input = inSubject ? subjectInput.current : bodyInput.current;
    if (!input) return;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    const added = `{{${field}}}`;
    const next = input.value.slice(0, start) + added + input.value.slice(end);
    flushSync(() => (inSubject ? onSubject(next) : onBody(next)));
    input.focus();
    input.setSelectionRange(start + added.length, start + added.length);
  }

  return (
    <>
      {channel !== 'sms' && (
        <Field
          ref={subjectInput}
          label={channel === 'push' ? 'Title' : 'Subject'}
          required
          maxLength={channel === 'push' ? 80 : 250}
          value={subject}
          onChange={(event) => onSubject(event.target.value)}
          onFocus={() => (lastFocused.current = 'subject')}
          autoComplete="off"
        />
      )}
      <Textarea
        ref={bodyInput}
        label="Message"
        required
        rows={{ email: 12, sms: 6, push: 4 }[channel]}
        maxLength={{ email: 20000, sms: 1000, push: 240 }[channel]}
        value={body}
        onChange={(event) => onBody(event.target.value)}
        onFocus={() => (lastFocused.current = 'body')}
      />
      <MergeFields fields={fields} onInsert={insert} />
      <MarkupHelp channel={channel} />
    </>
  );
}

/** The API may know fields that this page does not. */
const infoOf = (field: string) => (isKeyOf(MERGE_FIELDS, field) ? MERGE_FIELDS[field] : undefined);

function MergeFields({ fields, onInsert }: { fields: string[]; onInsert: (field: string) => void }) {
  return (
    <div role="group" aria-label="Insert a merge field">
      <p className="text-sm font-medium">Insert</p>
      <p className="text-xs text-muted">Adds a field at the cursor. It is replaced with the real value for each person.</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {fields.map((field) => (
          <button
            key={field}
            type="button"
            title={`{{${field}}}`}
            onClick={() => onInsert(field)}
            className="rounded-md border border-border bg-background px-2 py-1 text-xs font-medium hover:border-brand-ink focus-visible:outline-2 focus-visible:outline-brand-ink"
          >
            {infoOf(field)?.label ?? field}
          </button>
        ))}
      </div>
      {fields.map((field) => infoOf(field)?.hint && <p key={field} className="mt-2 text-xs text-muted">{infoOf(field)!.hint}</p>)}
    </div>
  );
}

function MarkupHelp({ channel }: { channel: AnyChannel }) {
  if (channel === 'push') return <p className="text-xs text-muted">Up to 240 characters. Others can read it on a locked phone, so leave out anything personal.</p>;
  if (channel === 'sms') return <p className="text-xs text-muted">Write links out in full. Up to 1,000 characters; long texts are sent, and charged, as several.</p>;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-muted">
      <dt className="font-mono">**bold**</dt>
      <dd>Bold words</dd>
      <dt className="font-mono">[Label](https://…)</dt>
      <dd>A link, or a button when it stands alone in a paragraph</dd>
      <dt>Blank line</dt>
      <dd>Starts a new paragraph</dd>
    </dl>
  );
}

function TestCard({ channel, category, subject, body, templateKey }: MessageText & { channel: Channel; templateKey?: string }) {
  const { orgId, me } = useStaff();
  const [sent, setSent] = useState<Message>();
  return (
    <Card title="Send me a test">
      <div className="space-y-3">
        <Form
          key={channel}
          submit="Send me a test"
          busy="Sending…"
          variant="secondary"
          onSubmit={async (form) => {
            setSent(undefined);
            if (body.trim() === '' || (channel === 'email' && subject.trim() === '')) return 'Write the message first.';
            const to = text(form, 'to');
            const result = await api.POST('/v1/orgs/{orgId}/messaging/test', {
              params: { path: { orgId } },
              body: { channel, category, body, templateKey, ...(channel === 'email' ? { subject } : {}), ...(to ? { to } : {}) },
            });
            const message = failure(result, 'Could not send the test');
            if (message) return message;
            setSent(result.data);
          }}
        >
          {channel === 'email' ? (
            <p className="text-sm text-muted">Sends the text as it is now, saved or not, with made-up values to {me.user.email}.</p>
          ) : (
            <Field
              label="Phone number"
              name="to"
              type="tel"
              required
              minLength={3}
              maxLength={40}
              hint="Where to send the text as it is now, saved or not, with made-up values."
            />
          )}
        </Form>
        {sent && <SendOutcome key={sent.id} message={sent} />}
      </div>
    </Card>
  );
}
