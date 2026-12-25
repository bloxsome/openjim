'use client';

import Link from 'next/link';
import { api, failure, type Automation, type AutomationRun, type MessageTemplate, type Plan } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { useLoad, useNewest } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Badge, Button, Card, EmptyState, LoadError, Loading, Switch, Table, Td, Th } from '@/app/ui';
import { filterWords } from './audience';

export type Trigger = Automation['trigger'];
export type TriggerType = Trigger['type'];

export const triggerLabels: Record<TriggerType, string> = {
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

export const templatesOf = (orgId: string) => () => api.GET('/v1/orgs/{orgId}/message-templates', { params: { path: { orgId } } });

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
