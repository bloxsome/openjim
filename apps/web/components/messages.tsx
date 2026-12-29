'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, failure, type Message, type MessageDetail, type MessagePreview, type MessageTemplate, type PersonMessaging } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { useDebounced, useLoad, useNewest, usePoll } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Details, EmptyState, ErrorNote, LoadError, Loading, Modal, Notice, Select, Table, Td, Th, type Tone } from '@/app/ui';
import { isKeyOf } from './options';

export type AnyChannel = Message['channel'];
/** What staff write on. Notifications in the app only go out along with a built-in message. */
export type Channel = Exclude<AnyChannel, 'push'>;
type Status = Message['status'];

export const channelLabels: Record<AnyChannel, string> = { email: 'Email', sms: 'Text', push: 'App' };
const nouns: Record<AnyChannel, string> = { email: 'email', sms: 'text', push: 'notification' };
/** For a message without a subject or words to show. */
const nameless: Record<AnyChannel, string> = { email: 'Email', sms: 'Text message', push: 'Notification' };

const statusLabels: Record<Status, string> = {
  queued: 'Waiting to send',
  sending: 'Sending',
  sent: 'Sent',
  delivered: 'Delivered',
  bounced: 'Bounced',
  complained: 'Reported as spam',
  failed: 'Could not be sent',
  skipped: 'Not sent',
  canceled: 'Canceled',
};
const statusTones: Record<Status, Tone> = {
  queued: 'info',
  sending: 'info',
  sent: 'good',
  delivered: 'good',
  bounced: 'bad',
  complained: 'bad',
  failed: 'bad',
  skipped: 'warn',
  canceled: 'neutral',
};

const blockReasons: Record<PersonMessaging['blocked'][number]['reason'], string> = {
  bounce: 'An earlier message to it could not be delivered',
  complaint: 'An earlier message was reported as spam',
  stop: 'They replied STOP to a text. Texting START undoes it',
  manual: 'Blocked by staff',
};
export const blockReason = (reason: PersonMessaging['blocked'][number]['reason']) => blockReasons[reason];

const isMoving = (m: Message) => m.status === 'queued' || m.status === 'sending';
/** On its way right now, as opposed to waiting for morning or for a later try. */
const isDue = (m: Message) => isMoving(m) && Math.abs(Date.now() - new Date(m.sendAfter).getTime()) < 120_000;

/** The status in words, with the reason or the time it is waiting for. */
export function MessageStatus({ message }: { message: Pick<Message, 'status' | 'detail' | 'sendAfter'> }) {
  const { timezone } = useStaff();
  const waiting = message.status === 'queued' && new Date(message.sendAfter).getTime() > Date.now();
  const notes = [message.detail, waiting && `Goes out ${formatDateTime(message.sendAfter, timezone)}`].filter(Boolean);
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Badge tone={statusTones[message.status]}>{statusLabels[message.status]}</Badge>
      {notes.length > 0 && <span className="max-w-xs text-xs whitespace-normal text-muted">{notes.join('. ')}</span>}
    </span>
  );
}

/** Follow a message that was just queued until it is settled, or is waiting for a later time. */
export function SendOutcome({ message, onSettled }: { message: Message; onSettled?: () => void }) {
  const { orgId, can, timezone } = useStaff();
  const allowed = can('message.read');
  const [current, setCurrent] = useState(message);
  const [checks, setChecks] = useState(0);
  const settled = useRef(onSettled);
  settled.current = onSettled;
  const follow = allowed && isDue(current) && checks < 15;

  useEffect(() => {
    if (!follow) {
      settled.current?.();
      return;
    }
    let canceled = false;
    const timer = setTimeout(async () => {
      const result = await api.GET('/v1/orgs/{orgId}/messages/{messageId}', { params: { path: { orgId, messageId: message.id } } }).catch(() => null);
      if (canceled) return;
      if (result?.data) setCurrent(result.data);
      setChecks((n) => n + 1);
    }, 1000);
    return () => {
      canceled = true;
      clearTimeout(timer);
    };
  }, [follow, checks, orgId, message.id]);

  const to = current.recipient;
  const later = new Date(current.sendAfter).getTime() > Date.now();
  let tone: 'info' | 'warning' | 'success' = 'info';
  let words: string;
  switch (current.status) {
    case 'sent':
    case 'delivered':
      tone = 'success';
      words = `Sent to ${to}.`;
      break;
    case 'queued':
    case 'sending':
      words = later
        ? `${current.detail ? `${current.detail}. ` : ''}It is waiting and goes out ${formatDateTime(current.sendAfter, timezone)}.`
        : follow
          ? `Sending to ${to}…`
          : `Waiting to be sent to ${to}.`;
      break;
    case 'canceled':
      words = 'Canceled before it was sent.';
      break;
    default:
      tone = 'warning';
      words = `${statusLabels[current.status]}${current.detail ? `: ${current.detail}` : ''}.`.replace(/\.\.$/, '.');
  }
  return (
    <div role="status">
      <Notice tone={tone}>{words}</Notice>
    </div>
  );
}

// Message bodies --------------------------------------------------------------------

/**
 * An email's HTML, shut in a frame that can run no script, submit no form and
 * reach nothing of this page. Links are sent to a new window, which the
 * sandbox refuses, so a click cannot replace the message with another site.
 */
function EmailFrame({ html, title }: { html: string; title: string }) {
  return (
    <iframe
      sandbox=""
      title={title}
      srcDoc={html.replace('<head>', '<head><base target="_blank">')}
      className="h-[28rem] w-full rounded-md border border-border bg-white"
    />
  );
}

/** Roughly as a locked phone shows it. */
function NotificationCard({ title, text }: { title: string | null; text: string }) {
  return (
    <div className="max-w-sm rounded-2xl bg-sunken px-4 py-3 text-sm break-words">
      <p className="font-semibold">{title}</p>
      <p>{text}</p>
    </div>
  );
}

function SmsBubble({ text }: { text: string }) {
  return <p className="max-w-sm rounded-2xl rounded-bl-sm bg-sunken px-4 py-2.5 text-sm break-words whitespace-pre-wrap">{text}</p>;
}

export type MessageText = { channel: AnyChannel; category: Message['category']; subject: string; body: string };

/** What a recipient would see, with sample values, while the text is being written. */
export function LivePreview({
  channel,
  category,
  subject,
  body,
  templateKey,
}: MessageText & { /** The built-in template being edited, which may use fields of its own. */ templateKey?: string }) {
  const { orgId } = useStaff();
  const text = useMemo(() => ({ channel, category, subject, body }), [channel, category, subject, body]);
  const settled = useDebounced(text, 400);
  const ready = settled.body.trim() !== '' && (settled.channel === 'sms' || settled.subject.trim() !== '');
  const preview = useLoad<MessagePreview>(
    ready ? () => api.POST('/v1/orgs/{orgId}/messaging/preview', { params: { path: { orgId } }, body: { ...settled, templateKey } }) : null,
    // Each field rather than `settled`, which is a new object after every pause in typing: text that was changed and put back is not read again.
    [orgId, settled.channel, settled.category, settled.subject, settled.body, templateKey],
  );
  if (!ready) return <p className="text-sm text-muted">Write {{ email: 'a subject and a message', sms: 'a message', push: 'a title and a message' }[channel]} to see it here.</p>;
  if (preview.error) return <ErrorNote>{preview.error}</ErrorNote>;
  if (!preview.data) return <Loading />;
  const { subject: line, text: plain, html, smsSegments } = preview.data;
  return (
    <div className="space-y-3" data-testid="preview">
      {html !== null ? (
        <>
          <p className="text-sm break-words">
            <span className="text-muted">Subject:</span> <span className="font-medium">{line}</span>
          </p>
          <EmailFrame html={html} title="Email preview" />
        </>
      ) : settled.channel === 'push' ? (
        <NotificationCard title={line} text={plain} />
      ) : (
        <>
          <SmsBubble text={plain} />
          {smsSegments !== null && (
            <p className="text-sm text-muted">
              {smsSegments === 1 ? 'Sent as 1 text.' : `Sent as ${smsSegments} texts: carriers charge for each one.`} Names and amounts of other lengths can change
              this.
            </p>
          )}
        </>
      )}
      <p className="text-xs text-muted">Shown with made-up values, such as “Mia” for the first name.</p>
    </div>
  );
}

// Log ---------------------------------------------------------------------------------

type LogFilter = { personId?: string; broadcastId?: string; automationId?: string; channel?: AnyChannel; status?: Status };

/** Messages sent, newest first: for the whole gym, or for one person, broadcast or automation. A new `refresh` value reads them again. */
export function MessageLog({
  personId,
  broadcastId,
  automationId,
  refresh = 0,
  empty = 'Receipts, class notices, invites and messages from staff are listed here once they go out.',
}: Pick<LogFilter, 'personId' | 'broadcastId' | 'automationId'> & { refresh?: number | string; empty?: string }) {
  const { orgId, can, timezone } = useStaff();
  const [channel, setChannel] = useState<AnyChannel | ''>('');
  const [status, setStatus] = useState<Status | ''>('');
  const [open, setOpen] = useState<Message>();

  const filter: LogFilter = {
    ...(personId ? { personId } : {}),
    ...(broadcastId ? { broadcastId } : {}),
    ...(automationId ? { automationId } : {}),
    ...(channel ? { channel } : {}),
    ...(status ? { status } : {}),
  };
  const log = useNewest<Message>(
    (limit, offset) => api.GET('/v1/orgs/{orgId}/messages', { params: { path: { orgId }, query: { ...filter, limit, offset } } }),
    [orgId, personId, broadcastId, automationId, channel, status, refresh],
  );
  const { rows, reload } = log;
  // Keep looking while something is on its way out.
  usePoll(rows.some(isDue), log);

  const filtered = channel !== '' || status !== '';
  const pick = (change: () => void) => {
    change();
    log.reset();
  };

  return (
    <div className="space-y-4">
      <div className="grid max-w-md grid-cols-2 gap-3">
        <Select label="Channel" value={channel} onChange={(event) => pick(() => setChannel(isKeyOf(channelLabels, event.target.value) ? event.target.value : ''))}>
          <option value="">All channels</option>
          <option value="email">Email</option>
          <option value="sms">Texts</option>
          <option value="push">App notifications</option>
        </Select>
        <Select label="Status" value={status} onChange={(event) => pick(() => setStatus(isKeyOf(statusLabels, event.target.value) ? event.target.value : ''))}>
          <option value="">Any status</option>
          {Object.entries(statusLabels).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </Select>
      </div>
      <LoadError error={log.error} onRetry={reload} />
      {!log.data && !log.error && <Loading />}
      {log.data?.length === 0 &&
        (filtered ? (
          <EmptyState title="No messages match">Choose another channel or status.</EmptyState>
        ) : (
          <EmptyState title="No messages yet">
            {empty}
          </EmptyState>
        ))}
      {rows.length > 0 && (
        <Table
          caption="Messages"
          head={
            <>
              <Th>To</Th>
              <Th>Message</Th>
              <Th>Channel</Th>
              <Th>Status</Th>
              <Th>Time</Th>
              <Th>
                <span className="sr-only">Actions</span>
              </Th>
            </>
          }
        >
          {rows.map((m) => (
            <tr key={m.id}>
              <Td>
                {!personId &&
                  (m.personId && can('people.read') ? (
                    <Link href={`/people/${m.personId}`} className="text-brand-ink underline">
                      {m.recipientName ?? 'View person'}
                    </Link>
                  ) : (
                    m.recipientName
                  ))}
                <span className={`block max-w-[15rem] break-all ${personId ? '' : 'text-xs text-muted'}`}>{m.recipient || 'No address'}</span>
              </Td>
              <Td className="max-w-xs">
                <button type="button" onClick={() => setOpen(m)} className="text-left font-medium break-words text-brand-ink underline">
                  {m.subject || m.excerpt || nameless[m.channel]}
                </button>
              </Td>
              <Td>{channelLabels[m.channel]}</Td>
              <Td>
                <MessageStatus message={m} />
              </Td>
              <Td className="whitespace-nowrap">{formatDateTime(m.sentAt ?? m.createdAt, timezone)}</Td>
              <Td>
                <CancelMessage message={m} onCanceled={reload} />
              </Td>
            </tr>
          ))}
        </Table>
      )}
      {log.more && (
        <Button variant="secondary" disabled={log.loading} onClick={log.loadMore}>
          {log.loading ? 'Loading…' : 'Load more'}
        </Button>
      )}
      {open && <MessageDialog message={rows.find((m) => m.id === open.id) ?? open} onClose={() => setOpen(undefined)} onChanged={reload} />}
    </div>
  );
}

function CancelMessage({ message, onCanceled }: { message: Message; onCanceled: () => void }) {
  const { orgId, can } = useStaff();
  if (message.status !== 'queued' || !can('message.send')) return null;
  return (
    <ActionButton
      busy="Canceling…"
      onAction={async () => {
        const result = await api.POST('/v1/orgs/{orgId}/messages/{messageId}/cancel', { params: { path: { orgId, messageId: message.id } } });
        const problem = failure(result, 'Could not cancel the message');
        if (problem) return problem;
        onCanceled();
      }}
    >
      Cancel sending
    </ActionButton>
  );
}

function MessageDialog({ message, onClose, onChanged }: { message: Message; onClose: () => void; onChanged: () => void }) {
  const { orgId, timezone } = useStaff();
  const detail = useLoad<MessageDetail>(
    () => api.GET('/v1/orgs/{orgId}/messages/{messageId}', { params: { path: { orgId, messageId: message.id } } }),
    [orgId, message.id, message.status],
  );
  return (
    <Modal title={message.subject || nameless[message.channel]} onClose={onClose} wide>
      <div className="space-y-4">
        <Details
          items={[
            ['To', [message.recipientName, message.recipient].filter(Boolean).join(', ') || 'No address'],
            ['Status', <MessageStatus key="status" message={message} />],
            ['Written', formatDateTime(message.createdAt, timezone)],
            ['Sent', message.sentAt ? formatDateTime(message.sentAt, timezone) : 'Not sent'],
            ['Kind', `${message.category === 'marketing' ? 'Marketing' : 'Service'} ${nouns[message.channel]}`],
          ]}
        />
        <ErrorNote>{detail.error}</ErrorNote>
        {!detail.data && !detail.error && <Loading />}
        {detail.data &&
          (detail.data.bodyText === null ? (
            <Notice>This message contained a personal sign-in link, so its text is not shown.</Notice>
          ) : detail.data.bodyHtml ? (
            <EmailFrame html={detail.data.bodyHtml} title="Email" />
          ) : detail.data.channel === 'push' ? (
            <NotificationCard title={detail.data.subject} text={detail.data.bodyText} />
          ) : (
            <SmsBubble text={detail.data.bodyText} />
          ))}
        <CancelMessage message={message} onCanceled={onChanged} />
      </div>
    </Modal>
  );
}

// Templates ---------------------------------------------------------------------------

/** Merge fields every email and text may use. The API lists fields per template; these are the ones all of them share. */
export const sharedFields = (templates: MessageTemplate[]): string[] => {
  const [first, ...rest] = templates.filter((t) => t.channel !== 'push');
  return (first?.fields ?? []).filter((field) => rest.every((t) => t.fields.includes(field)));
};

/** How to address a template: a built-in one by its key, the gym's own by id. */
export const templateRef = (t: MessageTemplate): string => t.key ?? t.id!;
