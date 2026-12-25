'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, failure, type Automation, type AutomationDryRun, type AutomationRun, type MessageTemplate, type Plan } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { useDebounced, useLoad, useNewest, useUnsavedWarning } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Badge, Button, Card, EmptyState, ErrorNote, Field, Form, LoadError, Loading, Notice, Select, Switch, Table, Td, Th } from '@/app/ui';
import { ConditionFields, conditionsBody, filterWords, people, type PeopleConditions } from './audience';
import { channelLabels } from './messages';

type Trigger = Automation['trigger'];
type TriggerType = Trigger['type'];

const triggerLabels: Record<TriggerType, string> = {
  lead_created: 'A new lead is added',
  member_joined: 'Someone becomes a member',
  membership_started: 'A membership or pack starts',
  membership_ended: 'Someone’s last membership ends',
  first_checkin: 'Someone checks in for the first time',
  no_checkin: 'An active member stays away',
  credits_left: 'A class pack runs low',
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function triggerWords(trigger: Trigger): string {
  if (trigger.type === 'no_checkin') return `An active member has not checked in for ${plural(trigger.days, 'day')}`;
  if (trigger.type === 'credits_left') return trigger.credits === 0 ? 'A class pack is used up' : `A class pack is down to ${plural(trigger.credits, 'class', 'classes')}`;
  return triggerLabels[trigger.type];
}

/** 0 -> at once, 48 -> after 2 days, 5 -> after 5 hours */
const delayWords = (hours: number) => (hours === 0 ? 'At once' : hours % 24 === 0 ? `After ${plural(hours / 24, 'day')}` : `After ${plural(hours, 'hour')}`);

const templatesOf = (orgId: string) => () => api.GET('/v1/orgs/{orgId}/message-templates', { params: { path: { orgId } } });

/** Switch an automation on or off, and hand back how it is now. */
export function AutomationSwitch({
  automation,
  onChanged,
  hideLabel = false,
  disabled = false,
  hint,
}: {
  automation: Automation;
  onChanged: (automation: Automation) => void;
  hideLabel?: boolean;
  disabled?: boolean;
  hint?: string;
}) {
  const { orgId, can } = useStaff();
  const on = automation.status === 'active';
  return (
    <Switch
      label={hideLabel ? `Run “${automation.name}”` : on ? 'Switched on' : 'Paused'}
      hideLabel={hideLabel}
      hint={hint}
      checked={on}
      disabled={disabled || !can('message.manage')}
      onChange={async (next) => {
        const result = await api.PATCH('/v1/orgs/{orgId}/automations/{automationId}', {
          params: { path: { orgId, automationId: automation.id } },
          body: { status: next ? 'active' : 'paused' },
        });
        const message = failure(result, 'Could not change this');
        if (message) return message;
        onChanged(result.data!);
      }}
    />
  );
}

// Editor ------------------------------------------------------------------------------

type StepDraft = { key: number; amount: string; unit: 'hours' | 'days'; templateId: string };
type Draft = { name: string; type: TriggerType; days: string; credits: string; conditions: PeopleConditions; steps: StepDraft[] };

let lastKey = 0;
const newStep = (): StepDraft => ({ key: ++lastKey, amount: '0', unit: 'days', templateId: '' });

function toDraft(automation: Automation | undefined): Draft {
  const trigger = automation?.trigger;
  return {
    name: automation?.name ?? '',
    type: trigger?.type ?? 'lead_created',
    days: String(trigger?.type === 'no_checkin' ? trigger.days : 14),
    credits: String(trigger?.type === 'credits_left' ? trigger.credits : 2),
    conditions: { personStatus: automation?.conditions.personStatus ?? [], planIds: automation?.conditions.planIds ?? [] },
    steps: automation
      ? automation.steps.map(({ delayHours, templateId }) => {
          const unit = delayHours % 24 === 0 ? ('days' as const) : ('hours' as const);
          return { key: ++lastKey, amount: String(unit === 'days' ? delayHours / 24 : delayHours), unit, templateId };
        })
      : [newStep()],
  };
}

const whole = (typed: string, min: number, max: number): number | undefined => {
  const n = /^\d+$/.test(typed.trim()) ? Number(typed.trim()) : NaN;
  return n >= min && n <= max ? n : undefined;
};

/** The trigger, or what is wrong with it. */
function readTrigger(draft: Draft): { trigger: Trigger } | { problem: string } {
  if (draft.type === 'no_checkin') {
    const days = whole(draft.days, 1, 365);
    return days === undefined ? { problem: 'The number of days is a whole number from 1 to 365.' } : { trigger: { type: 'no_checkin', days } };
  }
  if (draft.type === 'credits_left') {
    const credits = whole(draft.credits, 0, 50);
    return credits === undefined ? { problem: 'The number of classes left is a whole number from 0 to 50.' } : { trigger: { type: 'credits_left', credits } };
  }
  return { trigger: { type: draft.type } };
}

function readSteps(steps: StepDraft[]): { steps: Automation['steps'] } | { problem: string } {
  if (steps.length === 0) return { problem: 'Add at least one message.' };
  const read: Automation['steps'] = [];
  for (const [i, step] of steps.entries()) {
    const amount = whole(step.amount, 0, step.unit === 'days' ? 365 : 24 * 365);
    if (amount === undefined) return { problem: `Message ${i + 1}: the wait is a whole number, a year at most.` };
    if (!step.templateId) return { problem: `Message ${i + 1}: choose a template.` };
    read.push({ delayHours: step.unit === 'days' ? amount * 24 : amount, templateId: step.templateId });
  }
  return { steps: read };
}

/** What would be saved, to tell whether anything was changed. */
const contentOf = (draft: Draft) => JSON.stringify([draft.name.trim(), readTrigger(draft), conditionsBody(draft.conditions), draft.steps.map(({ key: _, ...step }) => step)]);

const LEAVE = 'Leave without saving? Your changes to this automation will be lost.';

/** Create an automation, or change one. `onDirty` tells whether there are changes not saved yet. */
export function AutomationEditor({ automation, onSaved, onDirty }: { automation?: Automation; onSaved: (automation: Automation) => void; onDirty?: (dirty: boolean) => void }) {
  const { orgId } = useStaff();
  const [draft, setDraft] = useState(() => toDraft(automation));
  const [baseline, setBaseline] = useState(() => contentOf(draft));
  const [saved, setSaved] = useState(false);
  const templates = useLoad<MessageTemplate[]>(templatesOf(orgId), [orgId]);
  const own = (templates.data ?? []).filter((t) => t.key === null);
  const change = (part: Partial<Draft>) => setDraft((d) => ({ ...d, ...part }));
  const dirty = contentOf(draft) !== baseline;
  useUnsavedWarning(dirty, LEAVE);
  useEffect(() => onDirty?.(dirty), [dirty, onDirty]);

  // Templates open in a tab of their own, so look again when the user comes back from there.
  const { reload } = templates;
  useEffect(() => {
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, [reload]);

  const setSteps = (update: (steps: StepDraft[]) => StepDraft[]) => setDraft((d) => ({ ...d, steps: update(d.steps) }));
  const move = (index: number, by: number) =>
    setSteps((steps) => {
      const next = [...steps];
      [next[index], next[index + by]] = [next[index + by]!, next[index]!];
      return next;
    });

  async function save() {
    setSaved(false);
    const trigger = readTrigger(draft);
    const steps = readSteps(draft.steps);
    if (draft.name.trim() === '') return 'Give the automation a name.';
    if ('problem' in trigger) return trigger.problem;
    if ('problem' in steps) return steps.problem;
    const body = { name: draft.name.trim(), ...trigger, conditions: conditionsBody(draft.conditions), ...steps };
    const result = automation
      ? await api.PATCH('/v1/orgs/{orgId}/automations/{automationId}', { params: { path: { orgId, automationId: automation.id } }, body })
      : await api.POST('/v1/orgs/{orgId}/automations', { params: { path: { orgId } }, body });
    const message = failure(result, 'Could not save the automation');
    if (message) return message;
    setBaseline(contentOf(draft));
    setSaved(true);
    onSaved(result.data!);
  }

  const marketing = draft.steps.map((s) => own.find((t) => t.id === s.templateId)).filter((t) => t?.category === 'marketing');

  return (
    <Form submit={automation ? 'Save automation' : 'Create automation'} onSubmit={save} className="space-y-6">
      <Card title="Who enters">
        <div className="space-y-5">
          <Field
            label="Automation name"
            required
            maxLength={120}
            value={draft.name}
            onChange={(event) => change({ name: event.target.value })}
            hint="Only staff see this."
            autoComplete="off"
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <Select label="Starts when" value={draft.type} onChange={(event) => change({ type: event.target.value as TriggerType })}>
              {Object.entries(triggerLabels).map(([type, label]) => (
                <option key={type} value={type}>
                  {label}
                </option>
              ))}
            </Select>
            {draft.type === 'no_checkin' && (
              <Field
                label="Days without a check-in"
                inputMode="numeric"
                required
                value={draft.days}
                onChange={(event) => change({ days: event.target.value })}
                hint="Once each time they stay away. They leave the automation when they check in."
                autoComplete="off"
              />
            )}
            {draft.type === 'credits_left' && (
              <Field
                label="Classes left"
                inputMode="numeric"
                required
                value={draft.credits}
                onChange={(event) => change({ credits: event.target.value })}
                hint="Once for each pack."
                autoComplete="off"
              />
            )}
          </div>
          <div className="space-y-4 border-t border-border pt-4">
            <p className="text-sm text-muted">
              Only people who meet these conditions enter. They are checked again before every message: whoever no longer meets them gets nothing more.
            </p>
            <ConditionFields value={draft.conditions} onChange={(conditions) => change({ conditions })} planHint="People with a current membership or pack." />
          </div>
          <DryRun draft={draft} />
        </div>
      </Card>

      <Card title="Messages">
        <div className="space-y-4">
          <LoadError error={templates.error} onRetry={reload} />
          {templates.data && own.length === 0 && (
            <Notice>
              Automations send your gym’s own templates, and there are none yet.{' '}
              <Link href="/messages/templates/new" target="_blank" className="text-brand-ink underline">
                Write a template
              </Link>{' '}
              and come back here to choose it.
            </Notice>
          )}
          {draft.type === 'lead_created' && marketing.length > 0 && (
            <Notice tone="warning">
              {marketing.length === 1 ? 'One of these messages uses a marketing template' : `${marketing.length} of these messages use marketing templates`}. A
              lead who has not agreed to news and offers does not get {marketing.length === 1 ? 'it' : 'them'}: the message is skipped, and the log says why.
              Leads agree when they join online and tick the box, or staff switch marketing on in the lead’s Messages tab after asking them.
            </Notice>
          )}
          <ol aria-label="Messages in order" className="space-y-3">
            {draft.steps.map((step, i) => {
              const template = own.find((t) => t.id === step.templateId);
              const set = (part: Partial<StepDraft>) => setSteps((steps) => steps.map((s) => (s.key === step.key ? { ...s, ...part } : s)));
              return (
                <li key={step.key}>
                  <fieldset className="rounded-md border border-border p-3">
                    <legend className="px-1 text-sm font-medium">Message {i + 1}</legend>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-[6rem_7rem_1fr]">
                      <Field label="Wait" inputMode="numeric" required value={step.amount} onChange={(event) => set({ amount: event.target.value })} autoComplete="off" />
                      <Select label="Unit" value={step.unit} onChange={(event) => set({ unit: event.target.value as StepDraft['unit'] })}>
                        <option value="hours">hours</option>
                        <option value="days">days</option>
                      </Select>
                      <div className="col-span-2 min-w-0 sm:col-span-1">
                        <Select label="Template" required value={step.templateId} onChange={(event) => set({ templateId: event.target.value })}>
                          <option value="">Choose a template</option>
                          {own.map((t) => (
                            <option key={t.id} value={t.id!}>
                              {t.name} ({channelLabels[t.channel].toLowerCase()})
                            </option>
                          ))}
                        </Select>
                      </div>
                    </div>
                    <p className="mt-1 text-xs text-muted">
                      Counted from {i === 0 ? 'when someone enters' : `message ${i}`}. 0 sends it at once.
                    </p>
                    <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                      {template && (
                        <>
                          {template.category === 'marketing' && <Badge tone="info">Marketing</Badge>}
                          <Link href={`/messages/templates/${template.id}`} target="_blank" className="text-brand-ink underline">
                            Edit template
                          </Link>
                        </>
                      )}
                      <span className="ml-auto flex gap-2">
                        <Button small variant="secondary" disabled={i === 0} aria-label={`Move message ${i + 1} up`} onClick={() => move(i, -1)}>
                          ↑
                        </Button>
                        <Button small variant="secondary" disabled={i === draft.steps.length - 1} aria-label={`Move message ${i + 1} down`} onClick={() => move(i, 1)}>
                          ↓
                        </Button>
                        <Button small variant="danger" aria-label={`Remove message ${i + 1}`} onClick={() => setSteps((steps) => steps.filter((s) => s.key !== step.key))}>
                          Remove
                        </Button>
                      </span>
                    </div>
                  </fieldset>
                </li>
              );
            })}
          </ol>
          {draft.steps.length < 20 && (
            <Button small variant="secondary" onClick={() => setSteps((steps) => [...steps, newStep()])}>
              Add a message
            </Button>
          )}
          {automation && automation.runs.active > 0 && (
            <p className="text-sm text-muted">
              {people(automation.runs.active)} {automation.runs.active === 1 ? 'is' : 'are'} in this automation now. After a change they go on with the message at their
              place in the new list.
            </p>
          )}
        </div>
      </Card>
      {saved && !dirty && (
        <p role="status" className="text-sm font-medium text-success">
          Automation saved.
        </p>
      )}
    </Form>
  );
}

/** How many people the trigger and conditions would pick, before anything is saved or sent. */
function DryRun({ draft }: { draft: Draft }) {
  const { orgId } = useStaff();
  const read = readTrigger(draft);
  const current = JSON.stringify('trigger' in read ? { trigger: read.trigger, conditions: conditionsBody(draft.conditions) } : null);
  const wanted = useDebounced(current, 400);
  const body = JSON.parse(wanted) as { trigger: Trigger; conditions: Automation['conditions'] } | null;
  const result = useLoad<AutomationDryRun>(
    body ? () => api.POST('/v1/orgs/{orgId}/automations/dry-run', { params: { path: { orgId } }, body }) : null,
    [orgId, wanted],
  );
  const { data } = result;
  if ('problem' in read) return <ErrorNote>{read.problem}</ErrorNote>;
  const others = data ? data.total - data.sample.length : 0;
  return (
    <div data-testid="dry-run" aria-live="polite" className="rounded-md border border-border bg-background px-3 py-2 text-sm">
      <LoadError error={result.error} onRetry={result.reload} />
      {!data && !result.error && <Loading label="Counting…" />}
      {data && (
        <div className={result.loading || current !== wanted ? 'opacity-50' : ''}>
          <p>
            <strong>{people(data.total)}</strong>{' '}
            {data.basis === 'now' ? 'would enter if you switched this on now.' : 'would have entered in the last 30 days.'}
          </p>
          {data.basis === 'now' && (
            <p className="mt-1 text-xs text-muted">These people reached that number of days within the last day. Those who stopped coming before that are not written to.</p>
          )}
          {data.sample.length > 0 && (
            <p className="mt-1 text-xs text-muted">
              {data.sample.map((p) => p.name).join(', ')}
              {others > 0 ? ` and ${others} more` : ''}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** The same settings for someone who may look but not change them. */
export function AutomationSummary({ automation, plans }: { automation: Automation; plans: Plan[] | undefined }) {
  const { orgId } = useStaff();
  const templates = useLoad<MessageTemplate[]>(templatesOf(orgId), [orgId]);
  return (
    <Card title="What it does">
      <div className="space-y-3 text-sm">
        <p>
          <span className="text-muted">Starts when:</span> {triggerWords(automation.trigger)}
        </p>
        <p>
          <span className="text-muted">For:</span> {filterWords(automation.conditions, plans)}
        </p>
        <ol aria-label="Messages in order" className="list-decimal space-y-1 pl-5">
          {automation.steps.map((step, i) => (
            <li key={i}>
              {delayWords(step.delayHours)}: {templates.data?.find((t) => t.id === step.templateId)?.name ?? 'a template'}
            </li>
          ))}
        </ol>
        <p className="text-muted">Your role does not let you change automations.</p>
      </div>
    </Card>
  );
}

// People in it ----------------------------------------------------------------------------

const runLabels = { active: ['In it now', 'info'], finished: ['Finished', 'good'], stopped: ['Left early', 'neutral'] } as const;

export function AutomationRuns({ automation }: { automation: Automation }) {
  const { orgId, can, timezone } = useStaff();
  const { id: automationId, steps } = automation;
  const runs = useNewest<AutomationRun>(
    (limit, offset) => api.GET('/v1/orgs/{orgId}/automations/{automationId}/runs', { params: { path: { orgId, automationId }, query: { limit, offset } } }),
    [orgId, automationId, automation.status, JSON.stringify([automation.runs, automation.counts, steps])],
  );
  return (
    <Card title="People">
      <LoadError error={runs.error} onRetry={runs.reload} />
      {!runs.data && !runs.error && <Loading />}
      {runs.data?.length === 0 && (
        <EmptyState title="Nobody has entered yet">
          {automation.status === 'active' ? 'People are listed here as soon as the trigger happens to them.' : 'This automation is paused. Switch it on to let people in.'}
        </EmptyState>
      )}
      {runs.rows.length > 0 && (
        <Table
          caption="People in this automation"
          head={
            <>
              <Th>Person</Th>
              <Th>Status</Th>
              <Th>Messages done</Th>
              <Th>Next message</Th>
              <Th>Entered</Th>
            </>
          }
        >
          {runs.rows.map((run) => (
            <tr key={run.id}>
              <Td>
                {can('people.read') ? (
                  <Link href={`/people/${run.personId}`} className="text-brand-ink underline">
                    {run.personName}
                  </Link>
                ) : (
                  run.personName
                )}
              </Td>
              <Td>
                <span className="inline-flex flex-col items-start gap-1">
                  <Badge tone={runLabels[run.status][1]}>{runLabels[run.status][0]}</Badge>
                  {run.detail && <span className="max-w-xs text-xs whitespace-normal text-muted">{run.detail}</span>}
                </span>
              </Td>
              <Td>
                {run.stepsDone} of {Math.max(steps.length, run.stepsDone)}
              </Td>
              <Td className="whitespace-nowrap">{run.nextStepAt ? (automation.status === 'paused' ? 'Paused' : formatDateTime(run.nextStepAt, timezone)) : 'None'}</Td>
              <Td className="whitespace-nowrap">{formatDateTime(run.startedAt, timezone)}</Td>
            </tr>
          ))}
        </Table>
      )}
      {runs.more && (
        <div className="mt-4">
          <Button variant="secondary" disabled={runs.loading} onClick={runs.loadMore}>
            {runs.loading ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}
    </Card>
  );
}
