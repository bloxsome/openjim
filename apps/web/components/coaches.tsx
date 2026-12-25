'use client';

import { useEffect, useRef, useState } from 'react';
import { api, errorMessage, failure, newRequestId, type ApiResult, type ClassCoach, type ClassSession, type CoachCandidate } from '@/lib/api';
import { text } from '@/lib/format';
import { useDebounced, useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Badge, Checkbox, ErrorNote, Form, Modal, Notice, Select, Textarea } from '@/app/ui';

/** Who coaches a class: the lead first, then who assists. */
export function coachNames(coaches: ClassCoach[]): string {
  const lead = coaches.find((c) => c.role === 'lead')?.name;
  const assistants = coaches.filter((c) => c.role === 'assistant').map((c) => c.name);
  if (!assistants.length) return lead ?? 'No coach';
  return `${lead ?? 'No lead coach'}, with ${assistants.join(' and ')}`;
}

/** What a manager should do something about before the class starts. */
export const needsAttention = (s: ClassSession): boolean =>
  s.status === 'scheduled' && new Date(s.startsAt).getTime() > Date.now() && (!s.coachUserId || s.coachIssues.length > 0 || s.cover !== null);

export function CoachState({ session: s }: { session: ClassSession }) {
  const names = s.coaches.length > 0 && <span>{coachNames(s.coaches)}</span>;
  if (!needsAttention(s)) return names || <span className="text-muted">No coach</span>;
  const nameOf = (userId: string) => s.coaches.find((c) => c.userId === userId)?.name;
  return (
    <span className="inline-block space-y-1">
      {names}
      {!s.coachUserId && (
        <span className="block">
          <Badge tone="warn">Needs a coach</Badge>
        </span>
      )}
      {s.cover && (
        <span className="block">
          {s.cover.escalated ? <Badge tone="bad">No cover found yet</Badge> : <Badge tone="info">Looking for cover</Badge>}
        </span>
      )}
      {s.coachIssues.map((issue) => (
        <span key={issue.userId + issue.message} className="block text-xs text-danger">
          {s.coaches.length > 1 && `${nameOf(issue.userId)}: `}
          {issue.message}
        </span>
      ))}
    </span>
  );
}

/** Qualifications are asked of the lead only: an assistant may be learning. */
const forAssistant = (c: CoachCandidate) => c.issues.filter((i) => i.kind !== 'not_qualified' && i.kind !== 'lapsed');

/** Coaches given in a form by CoachFields. */
export const chosenCoaches = (form: FormData) => {
  const coachUserId = text(form, 'coachUserId') ?? null;
  return { coachUserId, assistantUserIds: form.getAll('assistantUserIds').map(String).filter((id) => id !== coachUserId) };
};

const NOBODY: ClassCoach[] = [];

type Question = { key: string; ask: () => Promise<ApiResult<CoachCandidate[]>> };

/**
 * Lead and assistants, with those who are qualified and free first and what
 * speaks against the others. `question` is read again whenever the form
 * changes, as who is free depends on the class described there.
 */
export function CoachFields({
  question,
  current = NOBODY,
  confirm = false,
}: {
  question: (form: FormData) => Question | null;
  current?: ClassCoach[];
  /** Ask for a tick before someone new is assigned against a problem, which the API insists on for a class that exists. */
  confirm?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [asked, setAsked] = useState<Question | null>(null);
  const [lead, setLead] = useState(current.find((c) => c.role === 'lead')?.userId ?? '');
  const [assistants, setAssistants] = useState(current.filter((c) => c.role === 'assistant').map((c) => c.userId));
  const latest = useRef(question);
  latest.current = question;

  const read = () => {
    const form = root.current?.closest('form');
    const next = form ? latest.current(new FormData(form)) : null;
    setAsked((before) => (before?.key === next?.key ? before : next));
  };
  // After every render, too: some of what the class depends on is state of the form around this.
  useEffect(read);
  useEffect(() => {
    const form = root.current?.closest('form');
    form?.addEventListener('input', read);
    return () => form?.removeEventListener('input', read);
  }, []);

  const settled = useDebounced(asked);
  const load = useLoad<CoachCandidate[]>(settled ? settled.ask : null, [settled?.key]);
  const list = load.data ?? [];
  const free = list.filter((c) => c.issues.length === 0);
  const others = list.filter((c) => c.issues.length > 0);
  const chosen = list.find((c) => c.userId === lead);
  const wasOn = (id: string) => current.some((c) => c.userId === id);
  const problems = [
    ...(chosen && !wasOn(lead) ? chosen.issues.map((i) => ({ name: chosen.name, message: i.message })) : []),
    ...list.filter((c) => assistants.includes(c.userId) && c.userId !== lead && !wasOn(c.userId)).flatMap((c) => forAssistant(c).map((i) => ({ name: c.name, message: i.message }))),
  ];
  // Those already on the class can be kept, or taken off, even when they no longer coach.
  const gone = current.filter((c) => !list.some((l) => l.userId === c.userId));
  const possible = [...list, ...gone.map((c) => ({ ...c, issues: [] }))].filter((c) => c.userId !== lead);

  return (
    <div ref={root} className="space-y-3">
      <ErrorNote>{load.error}</ErrorNote>
      <Select
        label="Coach"
        name="coachUserId"
        value={lead}
        onChange={(event) => setLead(event.target.value)}
        hint={
          !asked
            ? 'Fill in when the class takes place to see who is free.'
            : load.data && list.length === 0
              ? 'Nobody is set up as a coach yet. Add coaches on the Coaches page.'
              : undefined
        }
      >
        <option value="">Nobody yet</option>
        {free.length > 0 && (
          <optgroup label="Qualified and free">
            {free.map((c) => (
              <option key={c.userId} value={c.userId}>
                {c.name}
              </option>
            ))}
          </optgroup>
        )}
        {others.length > 0 && (
          <optgroup label="Something speaks against it">
            {others.map((c) => (
              <option key={c.userId} value={c.userId}>
                {c.name}
              </option>
            ))}
          </optgroup>
        )}
        {gone.map((c) => (
          <option key={c.userId} value={c.userId}>
            {c.name}
          </option>
        ))}
      </Select>
      {assistants.map((id) => (
        <input key={id} type="hidden" name="assistantUserIds" value={id} />
      ))}
      {possible.length > 0 && (
        <details open={assistants.length > 0 || undefined}>
          <summary className="cursor-pointer text-sm font-medium">Assistants{assistants.length > 0 && ` (${assistants.length})`}</summary>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {possible.map((c) => (
              <Checkbox
                key={c.userId}
                checked={assistants.includes(c.userId)}
                onChange={(event) => setAssistants(event.target.checked ? [...assistants, c.userId] : assistants.filter((id) => id !== c.userId))}
                label={c.name}
                hint={forAssistant(c)
                  .map((i) => i.message)
                  .join('. ')}
              />
            ))}
          </div>
        </details>
      )}
      {problems.length > 0 && (
        <Notice tone="warning">
          <ul className="space-y-1">
            {problems.map((p) => (
              <li key={p.name + p.message}>
                <span className="font-medium">{p.name}:</span> {p.message}
              </li>
            ))}
          </ul>
          {confirm && (
            <div className="mt-2">
              <Checkbox name="allowIssues" required label="Assign anyway" />
            </div>
          )}
        </Notice>
      )}
    </div>
  );
}

/** Choose who coaches one class, or it and all following ones. */
export function AssignCoachesDialog({ session: s, onClose, onDone }: { session: ClassSession; onClose: () => void; onDone: (note: string) => void }) {
  const { orgId } = useStaff();
  const [scope, setScope] = useState<'this' | 'following'>('this');
  const upcoming = new Date(s.startsAt).getTime() > Date.now();
  const path = { orgId, sessionId: s.id };
  return (
    <Modal title={`Who coaches ${s.name}?`} onClose={onClose}>
      <Form
        submit="Save"
        onCancel={onClose}
        onSubmit={async (form) => {
          const result = await api.PUT('/v1/orgs/{orgId}/class-sessions/{sessionId}/coaches', {
            params: { path },
            body: { ...chosenCoaches(form), scope, allowIssues: form.get('allowIssues') === 'on' },
          });
          if (!result.data) return errorMessage(result.error, 'Could not change the coaches');
          const { changed, kept } = result.data;
          const classes = changed === 1 ? 'Changed one class.' : `Changed ${changed} classes.`;
          onDone(kept > 0 ? `${classes} ${kept === 1 ? 'One later class keeps the coaches it was given on its own.' : `${kept} later classes keep the coaches they were given on their own.`}` : classes);
        }}
      >
        <CoachFields
          confirm
          current={s.coaches}
          question={() => ({
            key: scope,
            ask: () => api.GET('/v1/orgs/{orgId}/class-sessions/{sessionId}/coach-candidates', { params: { path, query: { scope } } }),
          })}
        />
        {s.seriesId && upcoming && (
          <fieldset className="space-y-2 text-sm">
            <legend className="mb-1 font-medium">Change</legend>
            {(
              [
                ['this', 'Only this class', 'For a substitute. Later changes to the recurring class leave it alone.'],
                ['following', 'This and all following classes', 'Classes that were given their own coaches keep them.'],
              ] as const
            ).map(([id, label, hint]) => (
              <label key={id} className="flex items-start gap-2">
                <input type="radio" name="scope" className="mt-1 accent-(--oj-brand)" checked={scope === id} onChange={() => setScope(id)} />
                <span>
                  {label}
                  <span className="block text-xs text-muted">{hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
      </Form>
    </Modal>
  );
}

/** Ask for cover for yourself, or as a manager for one of a class's coaches. */
export function AskForCoverDialog({
  session,
  coach,
  onClose,
  onDone,
}: {
  session: { id: string; name: string };
  coach?: { userId: string; name: string };
  onClose: () => void;
  onDone: () => void;
}) {
  const { orgId } = useStaff();
  const [requestId] = useState(newRequestId);
  return (
    <Modal title={coach ? `Find cover for ${coach.name}?` : 'Ask for cover?'} onClose={onClose}>
      <Form
        submit="Ask for cover"
        busy="Asking…"
        onCancel={onClose}
        onSubmit={async (form) => {
          const note = String(form.get('note') ?? '').trim();
          const result = await api.POST('/v1/orgs/{orgId}/class-sessions/{sessionId}/cover', {
            params: { path: { orgId, sessionId: session.id } },
            body: { requestId, ...(coach ? { userId: coach.userId } : {}), ...(note ? { note } : {}) },
          });
          const message = failure(result, 'Could not ask for cover');
          if (message) return message;
          onDone();
        }}
      >
        <p className="text-sm">
          Every colleague who is qualified and free is asked to take {session.name}. The first to accept gets the class. Until then it stays with{' '}
          {coach ? coach.name : 'you'}, and managers are told if nobody accepts in time.
        </p>
        <Textarea label="Note to colleagues (optional)" name="note" rows={2} maxLength={500} />
      </Form>
    </Modal>
  );
}
