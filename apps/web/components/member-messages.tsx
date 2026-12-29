'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api, failure, type MyConversation, type MyConversationState } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { useLoad, usePoll, useRequestId, useUnsavedWarning } from '@/lib/hooks';
import { useMembership } from '@/lib/session';
import { ActionButton, Card, EmptyState, Form, LoadError, Loading, Notice, Textarea } from '@/app/ui';

const NAV = [
  { href: '/member', label: 'Home' },
  { href: '/member/appointments', label: 'Appointments' },
  { href: '/member/workouts', label: 'Workouts' },
  { href: '/member/records', label: 'Records' },
];
const MESSAGES = '/member/messages';

/** The member pages. Messages are among them where the gym takes them, or once took them and something was written. */
export function MemberNav() {
  const { orgId, child } = useMembership();
  const pathname = usePathname();
  const state = useLoad<MyConversationState>(() => api.GET('/v1/my/orgs/{orgId}/conversation/state', { params: { path: { orgId } } }), [orgId, child?.personId, pathname]);
  usePoll(true, state, 30_000);
  const [home, ...others] = NAV;
  // Second, so that it is in sight on a phone, where the later ones have to be scrolled to.
  const items = [home!, ...(state.data?.open || state.data?.started || pathname === MESSAGES ? [{ href: MESSAGES, label: 'Messages' }] : []), ...others];
  return (
    <nav aria-label="Member" className="mb-6 flex gap-1 overflow-x-auto border-b border-border">
      {items.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          aria-current={pathname === item.href ? 'page' : undefined}
          className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-brand ${
            pathname === item.href ? 'border-brand text-brand' : 'border-transparent text-muted hover:text-text'
          }`}
        >
          {item.label}
          {item.href === MESSAGES && state.data?.unread && pathname !== MESSAGES && (
            <span className="ml-1.5 inline-block h-2 w-2 rounded-full bg-brand">
              <span className="sr-only">new</span>
            </span>
          )}
        </Link>
      ))}
    </nav>
  );
}

type Message = MyConversation['messages'][number];

export function MemberMessages() {
  const { orgId, orgName, timezone, child } = useMembership();
  const path = { orgId };
  const loaded = useLoad<MyConversation>(() => api.GET('/v1/my/orgs/{orgId}/conversation', { params: { path } }), [orgId]);
  usePoll(true, loaded, 5000);
  const last = useRef<MyConversation>(undefined);
  if (loaded.data) last.current = loaded.data;
  const data = loaded.data ?? last.current;
  const [earlier, setEarlier] = useState<{ messages: Message[]; more: boolean }>();
  const [body, setBody] = useState('');
  const { idFor, settle } = useRequestId();
  useUnsavedWarning(body.trim() !== '', 'Leave without sending your message?');

  const newest = data?.messages.at(-1)?.id;
  const unread = data?.unread;
  useEffect(() => {
    if (!unread || !newest || document.hidden) return;
    void api.POST('/v1/my/orgs/{orgId}/conversation/read', { params: { path: { orgId } }, body: { upTo: newest } }).catch(() => undefined);
  }, [unread, newest, orgId, loaded.data]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [newest]);

  if (!data) return loaded.error ? <LoadError error={loaded.error} onRetry={loaded.reload} /> : <Loading />;
  const messages = [...new Map([...(earlier?.messages ?? []), ...data.messages].map((m) => [m.id, m])).values()];
  if (!data.open && messages.length === 0) return <EmptyState title="No messages here">{orgName} does not take messages here. Call or email them instead.</EmptyState>;

  return (
    <Card title={child ? `Messages about ${child.firstName}` : `Messages with ${orgName}`}>
      <div className="space-y-4">
        {messages.length === 0 ? (
          <p className="text-sm text-muted">Write to the staff of {orgName}. You get an email when they answer.</p>
        ) : (
          <div ref={box} role="log" aria-label="Messages" className="max-h-[55vh] space-y-3 overflow-y-auto rounded-lg border border-border p-3">
            {(earlier?.more ?? data.more) && (
              <div className="flex justify-center">
                <ActionButton
                  busy="Loading…"
                  onAction={async () => {
                    const result = await api.GET('/v1/my/orgs/{orgId}/conversation', { params: { path, query: { before: messages[0]!.id } } });
                    const problem = failure(result, 'Could not load earlier messages');
                    if (problem) return problem;
                    // With all that is shown, so that nothing is lost between the two as new ones come in.
                    setEarlier({ messages: [...result.data!.messages, ...messages], more: result.data!.more });
                  }}
                >
                  Earlier messages
                </ActionButton>
              </div>
            )}
            {messages.map((m) => (
              <article key={m.id} className={`flex flex-col ${m.fromGym ? 'items-start' : 'items-end'}`}>
                <p className={`max-w-[88%] rounded-2xl px-4 py-2.5 text-sm break-words whitespace-pre-wrap ${m.fromGym ? 'rounded-bl-sm bg-slate-100' : 'rounded-br-sm bg-brand/10'}`}>{m.body}</p>
                <p className="mt-1 text-xs text-muted">{[m.fromGym ? orgName : (m.by ?? 'You'), formatDateTime(m.at, timezone)].join(' · ')}</p>
              </article>
            ))}
          </div>
        )}
        {loaded.error && <LoadError error={loaded.error} onRetry={loaded.reload} />}
        {data.open ? (
          <Form
            submit="Send"
            busy="Sending…"
            onSubmit={async () => {
              const result = await api.POST('/v1/my/orgs/{orgId}/conversation/messages', { params: { path }, body: { requestId: idFor(body), body } });
              settle(result);
              const problem = failure(result, 'Could not send your message');
              if (problem) return problem;
              setBody('');
              loaded.reload();
            }}
          >
            <Textarea label="Message" rows={3} required maxLength={2000} value={body} onChange={(event) => setBody(event.target.value)} />
          </Form>
        ) : (
          <Notice>{orgName} no longer takes messages here. Call or email them instead.</Notice>
        )}
      </div>
    </Card>
  );
}
