'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import {
  api,
  errorCode,
  failure,
  OFFLINE,
  type Conversation,
  type ConversationSummary,
  type Inbox,
  type Person,
  type ReplyChannel,
  type ThreadItem,
} from '@/lib/api';
import { formatDateTime, fullName, text } from '@/lib/format';
import { useDebounced, useLoad, useNewest, usePoll, useRequestId, useUnsavedWarning } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Checkbox, EmptyState, ErrorNote, Field, Form, LoadError, Loading, Modal, Notice, Select, Switch, Textarea } from '@/app/ui';
import { AlreadyArrived, Bubble } from './conversation';
import { MessageStatus } from './messages';
import { isKeyOf } from './options';

export const inboxChannels: Record<ReplyChannel['channel'], string> = { app: 'In the app', sms: 'Text', email: 'Email' };

/** Tells the count in the menu and the list that something was read, answered or closed here, so that they need not wait. */
const CHANGED = 'openjim:inbox';
const announce = () => window.dispatchEvent(new Event(CHANGED));
function useAnnounced(reload: () => void) {
  useEffect(() => {
    window.addEventListener(CHANGED, reload);
    return () => window.removeEventListener(CHANGED, reload);
  }, [reload]);
}

const useInbox = () => {
  const { orgId, can } = useStaff();
  const allowed = can('inbox.read');
  const inbox = useLoad<Inbox>(allowed ? () => api.GET('/v1/orgs/{orgId}/inbox', { params: { path: { orgId } } }) : null, [orgId, allowed]);
  useAnnounced(inbox.reload);
  return inbox;
};

/** How many conversations are unread, for the menu. Nothing to those who may not read them. */
export function useUnreadConversations(): number | undefined {
  const { can } = useStaff();
  const inbox = useInbox();
  usePoll(can('inbox.read'), inbox, 30_000);
  return can('inbox.read') ? inbox.data?.unread : undefined;
}

// List --------------------------------------------------------------------------------

const statuses = { open: 'Open', done: 'Done', all: 'All' };
type Status = keyof typeof statuses;
const nameOf = (c: ConversationSummary) => c.person?.name ?? c.phone ?? 'Unknown';

export function ConversationList() {
  const { orgId, me, can, timezone } = useStaff();
  const { conversationId } = useParams<{ conversationId?: string }>();
  const [status, setStatus] = useState<Status>('open');
  const [assigned, setAssigned] = useState('');
  const [unread, setUnread] = useState(false);
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim());
  const inbox = useInbox();
  const list = useNewest<ConversationSummary>(
    (limit, offset) =>
      api.GET('/v1/orgs/{orgId}/conversations', {
        params: { path: { orgId }, query: { status, ...(assigned ? { assigned } : {}), ...(unread ? { unread: 'true' as const } : {}), ...(q ? { q } : {}), limit, offset } },
      }),
    [orgId, status, assigned, unread, q],
  );
  usePoll(true, list, 10_000);
  useAnnounced(list.reload);
  const filtered = assigned !== '' || unread || q !== '' || status !== 'open';

  return (
    <div className="space-y-4">
      <div className="space-y-3">
        <Field label="Search" type="search" maxLength={100} placeholder="Name, number, email or words" value={search} onChange={(event) => setSearch(event.target.value)} />
        <div className="grid grid-cols-2 gap-3">
          <Select label="Show" value={status} onChange={(event) => isKeyOf(statuses, event.target.value) && setStatus(event.target.value)}>
            {Object.entries(statuses).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
          <Select label="Assigned to" value={assigned} onChange={(event) => setAssigned(event.target.value)}>
            <option value="">Anyone</option>
            <option value="me">Me</option>
            <option value="none">Nobody</option>
            {inbox.data?.staff
              .filter((s) => s.userId !== me.user.id)
              .map((s) => (
                <option key={s.userId} value={s.userId}>
                  {s.name}
                </option>
              ))}
          </Select>
        </div>
        <Checkbox label="Unread only" checked={unread} onChange={(event) => setUnread(event.target.checked)} />
      </div>
      <LoadError error={list.error} onRetry={list.reload} />
      {!list.data && !list.error && <Loading />}
      {list.data?.length === 0 && (
        <EmptyState title={filtered ? 'No conversations match' : 'Nothing to answer'}>
          {filtered ? 'Change the filters or the search.' : 'Texts, answers to your emails and messages from members appear here.'}
        </EmptyState>
      )}
      {list.rows.length > 0 && (
        <ul aria-label="Conversations" className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
          {list.rows.map((c) => (
            <li key={c.id}>
              <Link
                href={`/inbox/${c.id}`}
                aria-current={c.id === conversationId ? 'page' : undefined}
                className={`block px-4 py-3 text-sm -outline-offset-2 ${c.id === conversationId ? 'bg-brand-soft' : 'hover:bg-sunken/60'}`}
              >
                <span className="flex items-center gap-2">
                  {c.unread && (
                    <span className="h-2 w-2 shrink-0 rounded-full bg-brand-ink">
                      <span className="sr-only">Unread</span>
                    </span>
                  )}
                  <span className={`min-w-0 flex-1 truncate ${c.unread ? 'font-semibold' : 'font-medium'}`}>{nameOf(c)}</span>
                  {c.person?.status === 'lead' && <Badge tone="info">Lead</Badge>}
                  {!c.person && <Badge tone="warn">Unknown</Badge>}
                  {c.status === 'done' && <Badge>Done</Badge>}
                </span>
                {c.last && (
                  <span className={`mt-0.5 block truncate ${c.unread ? '' : 'text-muted'}`}>
                    {c.last.fromGym && 'Gym: '}
                    {c.last.excerpt || 'No text'}
                  </span>
                )}
                <span className="mt-0.5 block truncate text-xs text-muted">
                  {c.lastMessageAt && formatDateTime(c.lastMessageAt, timezone)}
                  {c.assignedTo && ` · ${c.assignedTo.name}`}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {list.more && (
        <Button variant="secondary" disabled={list.loading} onClick={list.loadMore}>
          {list.loading ? 'Loading…' : 'Load more'}
        </Button>
      )}
      {inbox.data && (
        <div className="border-t border-border pt-4">
          <Switch
            label="Email me about new messages"
            hint="Once per conversation until somebody has read it. If it is assigned, only that person gets it."
            checked={inbox.data.emailMe}
            onChange={async (emailMe) => {
              const result = await api.PUT('/v1/orgs/{orgId}/inbox/notices', { params: { path: { orgId } }, body: { emailMe } });
              const problem = failure(result, 'Could not save this');
              if (problem) return problem;
              inbox.set({ ...inbox.data!, emailMe });
            }}
          />
          {!inbox.data.memberMessages && can('message.manage') && (
            <p className="mt-3 text-xs text-muted">
              Members cannot write to you in the app yet. Turn it on in the{' '}
              <Link href="/settings#email-and-texts" className="text-brand-ink underline">
                settings
              </Link>
              .
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// Conversation ------------------------------------------------------------------------

export function ConversationView({ id }: { id: string }) {
  const { orgId, can, timezone } = useStaff();
  const router = useRouter();
  const path = { orgId, conversationId: id };
  const loaded = useLoad<Conversation>(() => api.GET('/v1/orgs/{orgId}/conversations/{conversationId}', { params: { path } }), [orgId, id]);
  usePoll(true, loaded, 5000);
  const c = loaded.data;
  const wasThere = useRef(false);
  if (c) wasThere.current = true;
  const mayReply = can('inbox.reply');
  const { reload } = loaded;

  const latestId = c?.latestId;
  const unread = c?.unread;
  useEffect(() => {
    // Not while the page is in the background: nobody has seen it then.
    if (!mayReply || !unread || !latestId || document.hidden) return;
    void api
      .POST('/v1/orgs/{orgId}/conversations/{conversationId}/read', { params: { path: { orgId, conversationId: id } }, body: { upTo: latestId } })
      .then(announce)
      .catch(() => undefined);
  }, [mayReply, unread, latestId, orgId, id, loaded.data]);

  const back = (
    <p className="text-sm lg:hidden">
      <Link href="/inbox" className="inline-flex items-center text-brand-ink underline coarse:min-h-11">
        ← Inbox
      </Link>
    </p>
  );
  if (!c) {
    return (
      <div className="space-y-4">
        {back}
        {wasThere.current ? (
          <EmptyState title="This conversation is no longer here">It may have been moved into another one, or the person has deleted their account.</EmptyState>
        ) : loaded.error ? (
          <LoadError error={loaded.error} onRetry={reload} />
        ) : (
          <Loading />
        )}
      </div>
    );
  }
  const update = async (body: { status?: 'open' | 'done'; assignedTo?: string | null; unread?: true }) => {
    const problem = failure(await api.PATCH('/v1/orgs/{orgId}/conversations/{conversationId}', { params: { path }, body }), 'Could not save this');
    if (problem) return problem;
    announce();
    reload();
  };

  return (
    <section aria-label={`Conversation with ${nameOf(c)}`} className="space-y-4">
      {back}
      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="min-w-0 font-display text-xl break-words">
            {c.person && can('people.read') ? (
              <Link href={`/people/${c.person.id}`} className="hover:underline">
                {c.person.name}
              </Link>
            ) : (
              nameOf(c)
            )}
          </h2>
          {c.person?.status === 'lead' && <Badge tone="info">Lead</Badge>}
          <Badge tone={c.status === 'open' ? 'good' : 'neutral'}>{c.status === 'open' ? 'Open' : 'Done'}</Badge>
        </div>
        {mayReply ? (
          <div className="flex flex-wrap items-end gap-2">
            <Assign conversation={c} onChange={(assignedTo) => update({ assignedTo })} />
            <ActionButton onAction={() => update({ status: c.status === 'open' ? 'done' : 'open' })}>{c.status === 'open' ? 'Mark as done' : 'Reopen'}</ActionButton>
            <ActionButton
              onAction={async () => {
                const problem = await update({ unread: true });
                if (problem) return problem;
                // Staying here would count as reading it.
                router.push('/inbox');
              }}
            >
              Mark as unread
            </ActionButton>
          </div>
        ) : (
          c.assignedTo && <p className="text-sm text-muted">Assigned to {c.assignedTo.name}</p>
        )}
      </header>

      <Whose conversation={c} onChanged={reload} />
      {c.dropped > 0 && (
        <Notice tone="warning">
          {c.dropped === 1 ? '1 message was' : `${c.dropped} messages were`} not kept, because more came in within an hour than anybody could answer.
        </Notice>
      )}
      <ErrorNote>{loaded.error}</ErrorNote>
      <ThreadBox conversation={c} timezone={timezone} onChanged={reload} />
      {mayReply && <Reply conversation={c} onSent={reload} />}
    </section>
  );
}

function Assign({ conversation: c, onChange }: { conversation: Conversation; onChange: (userId: string | null) => Promise<string | undefined | void> }) {
  const inbox = useInbox();
  const [error, setError] = useState<string>();
  const staff = inbox.data?.staff ?? [];
  // Somebody whose role no longer lets them answer is still shown as who has it.
  const shown = c.assignedTo && !staff.some((s) => s.userId === c.assignedTo!.userId) ? [...staff, c.assignedTo] : staff;
  return (
    <div className="w-48">
      <Select
        label="Assigned to"
        value={c.assignedTo?.userId ?? ''}
        onChange={async (event) => setError((await onChange(event.target.value || null).catch(() => OFFLINE)) ?? undefined)}
      >
        <option value="">Nobody</option>
        {shown.map((s) => (
          <option key={s.userId} value={s.userId}>
            {s.name}
          </option>
        ))}
      </Select>
      {error && (
        <p role="alert" className="mt-1 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** What is not certain about who writes, and what staff can do about it. */
function Whose({ conversation: c, onChanged }: { conversation: Conversation; onChanged: () => void }) {
  const { orgId, can } = useStaff();
  const router = useRouter();
  const [open, setOpen] = useState<'link' | 'lead'>();
  const mayReply = can('inbox.reply');
  const goTo = (id: string) => {
    announce();
    router.push(`/inbox/${id}`);
  };
  const names = (people: Array<{ name: string }>) => people.map((p) => p.name).join(', ');

  if (!c.person) {
    const known = c.sharedNumbers.flatMap((s) => s.people);
    return (
      <>
        <Notice tone="warning">
          <p>
            {known.length > 0
              ? `Several people have this number: ${names(known)}. Ask who is writing before you answer about one of them.`
              : 'Nobody at the gym is known by this number.'}
          </p>
          {mayReply && (
            <div className="mt-2 flex flex-wrap gap-2">
              {(known.length > 0 || can('people.read')) && (
                <Button small variant="secondary" onClick={() => setOpen('link')}>
                  Link to a person
                </Button>
              )}
              {can('people.manage') && (
                <Button small variant="secondary" onClick={() => setOpen('lead')}>
                  Add as a lead
                </Button>
              )}
            </div>
          )}
        </Notice>
        {open === 'link' && <LinkDialog conversation={c} suggested={known} onClose={() => setOpen(undefined)} onLinked={goTo} />}
        {open === 'lead' && (
          <Modal title="Add as a lead" onClose={() => setOpen(undefined)}>
            <Form
              submit="Add lead"
              onCancel={() => setOpen(undefined)}
              onSubmit={async (form) => {
                const email = text(form, 'email');
                const result = await api.POST('/v1/orgs/{orgId}/conversations/{conversationId}/lead', {
                  params: { path: { orgId, conversationId: c.id } },
                  body: { firstName: text(form, 'firstName') ?? '', lastName: text(form, 'lastName') ?? '', ...(email ? { email } : {}) },
                });
                const problem = failure(result, 'Could not add the lead');
                if (problem) return problem;
                goTo(result.data!.id);
              }}
            >
              <p className="text-sm text-muted">With the number {c.phone}.</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="First name" name="firstName" required maxLength={80} />
                <Field label="Last name" name="lastName" required maxLength={80} />
              </div>
              <Field label="Email (optional)" name="email" type="email" maxLength={254} />
            </Form>
          </Modal>
        )}
      </>
    );
  }
  if (!c.sharedNumbers.length && !c.linkedNumbers.length) return null;
  return (
    <div className="space-y-2">
      {c.sharedNumbers.map((s) => (
        <Notice key={s.phone} tone="warning">
          {names(s.people)} {s.people.length === 1 ? 'has' : 'have'} the number {s.phone} too, so a text from it may be theirs.
        </Notice>
      ))}
      {c.linkedNumbers.map((phone) => (
        <div key={phone} className="flex flex-wrap items-center gap-2 text-sm text-muted">
          <span>Also writes from {phone}</span>
          {mayReply && (
            <ActionButton
              variant="ghost"
              confirm={{ title: 'Not their number?', body: `Texts from and to ${phone} move out of this conversation into one of their own.`, action: 'Move them out' }}
              onAction={async () => {
                const result = await api.POST('/v1/orgs/{orgId}/conversations/{conversationId}/unlink', { params: { path: { orgId, conversationId: c.id } }, body: { phone } });
                const problem = failure(result, 'Could not undo the link');
                if (problem) {
                  onChanged();
                  return problem;
                }
                goTo(result.data!.id);
              }}
            >
              Not their number
            </ActionButton>
          )}
        </div>
      ))}
    </div>
  );
}

function LinkDialog({
  conversation: c,
  suggested,
  onClose,
  onLinked,
}: {
  conversation: Conversation;
  suggested: Array<{ id: string; name: string }>;
  onClose: () => void;
  onLinked: (id: string) => void;
}) {
  const { orgId, can } = useStaff();
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState<string>();
  const q = useDebounced(search.trim());
  const found = useLoad<Person[]>(q ? () => api.GET('/v1/orgs/{orgId}/people', { params: { path: { orgId }, query: { q, limit: 8 } } }) : null, [orgId, q]);
  const people = q ? (found.data ?? []).map((p) => ({ id: p.id, name: fullName(p), detail: p.email ?? p.phone })) : suggested.map((p) => ({ ...p, detail: c.phone }));
  return (
    <Modal title="Whose number is it?" onClose={onClose}>
      <Form
        submit="Link"
        disabled={!chosen || !people.some((p) => p.id === chosen)}
        onCancel={onClose}
        onSubmit={async (form) => {
          const result = await api.POST('/v1/orgs/{orgId}/conversations/{conversationId}/link', {
            params: { path: { orgId, conversationId: c.id } },
            body: { personId: chosen!, savePhone: form.get('savePhone') === 'on' },
          });
          const problem = failure(result, 'Could not link them');
          if (problem) return problem;
          onLinked(result.data!.id);
        }}
      >
        <p className="text-sm text-muted">These messages, and later texts from {c.phone}, go into the conversation with them.</p>
        {can('people.read') && <Field label="Find a person" type="search" value={search} onChange={(event) => setSearch(event.target.value)} />}
        <ErrorNote>{found.error}</ErrorNote>
        {q && found.data?.length === 0 && <p className="text-sm text-muted">Nobody found.</p>}
        {people.length > 0 && (
          <fieldset>
            <legend className="sr-only">Person</legend>
            <div className="divide-y divide-border rounded-md border border-border">
              {people.map((p) => (
                <label key={p.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                  <input type="radio" name="person" checked={chosen === p.id} onChange={() => setChosen(p.id)} className="h-4.5 w-4.5 shrink-0 accent-(--oj-brand)" />
                  <span className="min-w-0">
                    <span className="block font-medium break-words">{p.name}</span>
                    {p.detail && <span className="block text-xs break-all text-muted">{p.detail}</span>}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {can('people.manage') && <Checkbox name="savePhone" label="Put this number on their profile" hint="In place of the one that is there now." />}
      </Form>
    </Modal>
  );
}

// Messages ----------------------------------------------------------------------------

/** The messages read so far: the latest page as it is now, and whatever came before it. */
function useThread(c: Conversation) {
  const { orgId } = useStaff();
  const [earlier, setEarlier] = useState<ThreadItem[]>([]);
  const [more, setMore] = useState(c.thread.more);
  const shown = useRef(c.thread.items);
  const { items: latest } = c.thread;
  const first = latest[0];
  const isLatest = new Set(latest.map((i) => i.id));
  // As new ones come in, the oldest of the page before drop out of it. They stay on the screen.
  const kept = new Map([...earlier, ...shown.current].filter((i) => !isLatest.has(i.id) && first && i.at <= first.at).map((i) => [i.id, i]));
  const items = [...kept.values(), ...latest];
  shown.current = items;
  const loadEarlier = async () => {
    const result = await api.GET('/v1/orgs/{orgId}/conversations/{conversationId}/messages', {
      params: { path: { orgId, conversationId: c.id }, query: { before: items[0]!.id } },
    });
    const problem = failure(result, 'Could not load earlier messages');
    if (problem) return problem;
    setEarlier([...result.data!.items, ...kept.values()]);
    setMore(result.data!.more);
  };
  return { items, more, loadEarlier };
}

function ThreadBox({ conversation: c, timezone, onChanged }: { conversation: Conversation; timezone: string; onChanged: () => void }) {
  const { items, more, loadEarlier } = useThread(c);
  const box = useRef<HTMLDivElement>(null);
  const newest = items.at(-1)?.id;
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [newest]);

  // What OpenJim sent on its own is one line however much of it there is, so that it does not bury what people wrote.
  const groups: ThreadItem[][] = [];
  for (const item of items) {
    const before = groups.at(-1);
    if (item.kind === 'automatic' && before?.[0]!.kind === 'automatic') before.push(item);
    else groups.push([item]);
  }
  return (
    <div ref={box} role="log" aria-label="Messages" className="max-h-[55vh] min-h-40 space-y-3 overflow-y-auto rounded-xl border border-border bg-surface p-3 sm:p-4">
      {more && (
        <div className="flex justify-center">
          <ActionButton busy="Loading…" onAction={loadEarlier}>
            Earlier messages
          </ActionButton>
        </div>
      )}
      {items.length === 0 && <p className="py-8 text-center text-sm text-muted">Nothing has been written yet.</p>}
      {groups.map((group) => (group[0]!.kind === 'automatic' ? <Automatic key={group[0]!.id} items={group} timezone={timezone} /> : <Written key={group[0]!.id} item={group[0]!} onChanged={onChanged} />))}
    </div>
  );
}

function Automatic({ items, timezone }: { items: ThreadItem[]; timezone: string }) {
  const line = (i: ThreadItem) => `${i.subject} · ${inboxChannels[i.channel].toLowerCase()} · ${formatDateTime(i.at, timezone)}`;
  if (items.length === 1) return <p className="text-center text-xs break-words text-muted">Sent automatically: {line(items[0]!)}</p>;
  return (
    <details className="text-center text-xs text-muted">
      <summary className="cursor-pointer">{items.length} automatic messages</summary>
      <ul className="mt-1 space-y-1">
        {items.map((i) => (
          <li key={i.id} className="break-words">
            {line(i)}
          </li>
        ))}
      </ul>
    </details>
  );
}

function Written({ item: i, onChanged }: { item: ThreadItem; onChanged: () => void }) {
  const { orgId, can, timezone } = useStaff();
  const notOut = i.delivery && i.delivery.status !== 'sent' && i.delivery.status !== 'delivered';
  return (
    <article className={`flex flex-col ${i.fromGym ? 'items-end' : 'items-start'}`}>
      <Bubble mine={i.fromGym} subject={i.subject}>
        {i.body ? <p className="break-words whitespace-pre-wrap">{i.body}</p> : <p className="text-muted italic">No text</p>}
      </Bubble>
      <div className={`mt-1 max-w-[88%] space-y-1 text-xs text-muted ${i.fromGym ? 'text-right' : ''}`}>
        <p className="break-words">
          {[i.by, inboxChannels[i.channel], formatDateTime(i.at, timezone), i.read === null ? null : i.read ? 'Read' : 'Not read yet'].filter(Boolean).join(' · ')}
        </p>
        {i.otherAddress && <p className="break-words text-warning">From {i.address}, which is not an address of theirs. Anybody can have sent it.</p>}
        {i.attachments > 0 && <p>{i.attachments === 1 ? 'A file' : `${i.attachments} files`} came with it. OpenJim does not keep files, so ask for them another way.</p>}
        {i.note && <p className="break-words">{i.note}</p>}
        {notOut && (
          <div className="flex flex-wrap items-start justify-end gap-2">
            <MessageStatus message={i.delivery!} />
            {i.delivery!.status === 'queued' && can('message.send') && (
              <ActionButton
                variant="ghost"
                onAction={async () => {
                  const result = await api.POST('/v1/orgs/{orgId}/messages/{messageId}/cancel', { params: { path: { orgId, messageId: i.delivery!.messageId } } });
                  const problem = failure(result, 'Could not cancel the message');
                  if (problem) return problem;
                  onChanged();
                }}
              >
                Cancel sending
              </ActionButton>
            )}
          </div>
        )}
      </div>
    </article>
  );
}

// Answer ------------------------------------------------------------------------------

/** The channel they last wrote on, if it can be used, or the first that can. */
function likely(c: Conversation): ReplyChannel['channel'] | undefined {
  const usable = c.channels.filter((w) => !w.reason).map((w) => w.channel);
  const theirs = c.thread.items.findLast((i) => i.kind === 'message' && !i.fromGym)?.channel;
  return theirs && usable.includes(theirs) ? theirs : usable[0];
}

function Reply({ conversation: c, onSent }: { conversation: Conversation; onSent: () => void }) {
  const { orgId, timezone } = useStaff();
  const [picked, setPicked] = useState<ReplyChannel['channel']>();
  const [body, setBody] = useState('');
  const [subject, setSubject] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // The server said it is quiet hours before the conversation, read a moment earlier, did.
  const [late, setLate] = useState(false);
  const [arrived, setArrived] = useState(false);
  // Without what is in it: after a lost answer, a corrected text must not go out next to the first one.
  const { idFor, settle, startOver } = useRequestId();
  useUnsavedWarning(body.trim() !== '', 'Leave without sending your answer?');
  // What was on the screen when they began to write: the answer stays on that channel whatever comes in, and is refused if a colleague has answered since.
  const [begun, setBegun] = useState<{ channel: ReplyChannel['channel'] | undefined; seen: string | null | undefined }>();
  const way = c.channels.find((w) => w.channel === (picked ?? begun?.channel ?? likely(c)) && !w.reason);
  const quiet = way?.channel === 'sms' && (c.quietUntil !== null || late);

  function write(next: string) {
    setBody(next);
    if (next.trim() !== '') return setBegun(begun ?? { channel: way?.channel, seen: c.latestId });
    // Whoever empties the field is done with that answer, whatever became of it.
    setBegun(undefined);
    setArrived(false);
    setLate(false);
    startOver();
  }
  function clear() {
    write('');
    setSubject(undefined);
  }

  async function send(quietHours?: 'send' | 'wait') {
    if (!way || busy) return;
    if (!body.trim()) return setError('Write a message.');
    setBusy(true);
    setError(undefined);
    const answer = { channel: way.channel, body, ...(way.channel === 'email' && subject?.trim() ? { subject } : {}), ...(quietHours ? { quietHours } : {}) };
    try {
      const result = await api.POST('/v1/orgs/{orgId}/conversations/{conversationId}/replies', {
        params: { path: { orgId, conversationId: c.id } },
        body: { ...answer, requestId: idFor(), seen: begun?.seen === undefined ? c.latestId : begun.seen },
      });
      settle(result);
      const problem = failure(result, 'Could not send this');
      const code = errorCode(result.error);
      if (!problem) {
        clear();
        announce();
      } else if (code === 'already_sent') setArrived(true);
      else if (code === 'quiet_hours') setLate(true);
      else setError(problem);
      // What was sent meanwhile is shown now, so sending again is a decision made knowing it.
      if (code === 'already_sent' || code === 'answered_meanwhile') setBegun({ channel: way.channel, seen: undefined });
      // Also when it was refused for something that is not on the screen yet: a colleague's answer, or the first try.
      if (code !== 'person_deleted') onSent();
    } catch {
      setError(OFFLINE);
    }
    setBusy(false);
  }

  return (
    <form
      aria-label="Answer"
      className="space-y-4 rounded-xl border border-border bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!quiet && !arrived) void send();
      }}
    >
      <fieldset>
        <legend className="text-sm font-medium">Answer</legend>
        <div className="mt-2 space-y-2">
          {c.channels.map((w) => (
            <label key={w.channel} className={`flex items-start gap-2 text-sm ${w.reason ? 'text-muted' : ''}`}>
              <input
                type="radio"
                name="channel"
                disabled={w.reason !== null}
                checked={way?.channel === w.channel}
                onChange={() => setPicked(w.channel)}
                className="mt-0.5 h-4.5 w-4.5 shrink-0 accent-(--oj-brand)"
              />
              <span className="min-w-0 break-words">
                <span className="font-medium">{inboxChannels[w.channel]}</span>{' '}
                <span className="text-muted">{w.reason ?? [w.address, w.to && (w.to !== c.person?.name || !w.address) && w.to].filter(Boolean).join(', ')}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {!way ? (
        <Notice tone="warning">There is no way to reach them from here.</Notice>
      ) : (
        <>
          {way.channel === 'email' && <Field label="Subject" maxLength={250} value={subject ?? c.emailSubject} onChange={(event) => setSubject(event.target.value)} />}
          <Textarea label="Message" rows={4} maxLength={5000} value={body} onChange={(event) => write(event.target.value)} />
          <ErrorNote>{error}</ErrorNote>
          {arrived ? (
            <AlreadyArrived
              what="answer"
              onAgain={() => {
                startOver();
                setArrived(false);
              }}
              onDiscard={clear}
            />
          ) : quiet ? (
            <>
              <Notice tone="warning">It is quiet hours at the gym. A text can wait until {c.quietUntil ? formatDateTime(c.quietUntil, timezone) : 'they end'}, or go out now and perhaps wake them.</Notice>
              <div className="flex flex-wrap gap-2">
                <Button disabled={busy} onClick={() => void send('wait')}>
                  Send when quiet hours end
                </Button>
                <Button variant="secondary" disabled={busy} onClick={() => void send('send')}>
                  Send now
                </Button>
              </div>
            </>
          ) : (
            <Button type="submit" disabled={busy}>
              {busy ? 'Sending…' : 'Send'}
            </Button>
          )}
        </>
      )}
    </form>
  );
}

/** From a profile to the conversation with that person. */
export function ConversationButton({ personId }: { personId: string }) {
  const { orgId } = useStaff();
  const router = useRouter();
  return (
    <ActionButton
      small={false}
      onAction={async () => {
        const result = await api.PUT('/v1/orgs/{orgId}/people/{personId}/conversation', { params: { path: { orgId, personId } } });
        const problem = failure(result, 'Could not open the conversation');
        if (problem) return problem;
        router.push(`/inbox/${result.data!.id}`);
      }}
    >
      Conversation
    </ActionButton>
  );
}
