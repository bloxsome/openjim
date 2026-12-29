'use client';

import { useEffect, useRef, useState } from 'react';
import { api, errorCode, failure, type MyConversation } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { useLoad, usePoll, useRequestId, useUnsavedWarning } from '@/lib/hooks';
import { useMembership } from '@/lib/session';
import { AlreadyArrived, Bubble } from './conversation';
import { ActionButton, Card, EmptyState, Form, LoadError, Loading, Notice, Textarea } from '@/app/ui';

type Message = MyConversation['messages'][number];

export function MemberMessages() {
  const { orgId, orgName, timezone, child } = useMembership();
  const path = { orgId };
  const loaded = useLoad<MyConversation>(() => api.GET('/v1/my/orgs/{orgId}/conversation', { params: { path } }), [orgId]);
  usePoll(true, loaded, 5000);
  const { data } = loaded;
  const [earlier, setEarlier] = useState<{ messages: Message[]; more: boolean }>();
  const [body, setBody] = useState('');
  const [arrived, setArrived] = useState(false);
  // Without what is in it: after a lost answer, a corrected text must not go out next to the first one.
  const { idFor, settle, startOver } = useRequestId();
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

  function write(next: string) {
    setBody(next);
    // Whoever empties the field is done with that message, whatever became of it.
    if (next.trim() !== '') return;
    setArrived(false);
    startOver();
  }
  async function send() {
    if (!body.trim()) return 'Write a message.';
    const result = await api.POST('/v1/my/orgs/{orgId}/conversation/messages', { params: { path }, body: { requestId: idFor(), body } });
    settle(result);
    const problem = failure(result, 'Could not send your message');
    // Also after a refusal, which can be about something that is not on the screen yet: the first try, or that the gym takes no more messages.
    loaded.reload();
    if (errorCode(result.error) === 'already_sent') return setArrived(true);
    if (problem) return problem;
    write('');
  }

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
                <Bubble mine={!m.fromGym}>
                  <p className="break-words whitespace-pre-wrap">{m.body}</p>
                </Bubble>
                <p className="mt-1 text-xs text-muted">{[m.fromGym ? orgName : (m.by ?? 'You'), formatDateTime(m.at, timezone)].join(' · ')}</p>
              </article>
            ))}
          </div>
        )}
        <LoadError error={loaded.error} onRetry={loaded.reload} />
        {data.open ? (
          <Form submit="Send" busy="Sending…" disabled={arrived} onSubmit={send}>
            <Textarea label="Message" rows={3} required maxLength={2000} value={body} onChange={(event) => write(event.target.value)} />
            {arrived && (
              <AlreadyArrived
                what="message"
                onAgain={() => {
                  startOver();
                  setArrived(false);
                }}
                onDiscard={() => write('')}
              />
            )}
          </Form>
        ) : (
          <Notice>{orgName} no longer takes messages here. Call or email them instead.</Notice>
        )}
      </div>
    </Card>
  );
}
