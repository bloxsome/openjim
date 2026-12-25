'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api, errorMessage, failure, type CoachPrivate, type PayPeriod } from '@/lib/api';
import { addDays, formatCalendarDate, formatDateRange, formatMoney, moneyHint, parseMoney, text, todayIn } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { oneOf } from './choice';
import { ActionButton, Badge, Button, Card, EmptyState, ErrorNote, Field, Form, Loading, Modal, Notice, Select, Table, Td, Textarea, Th } from '@/app/ui';

export const BASIS = { class: 'per class', hour: 'per hour', head: 'per person who came' } as const;
const ROLE = { lead: 'Leading', assistant: 'Assisting', appointment: 'Appointments' } as const;

/** Pay rates and notes: what neither members, other staff nor the coach can see without the permission. */
export function PrivateCard({ userId }: { userId: string }) {
  const { orgId, can, timezone } = useStaff();
  const manage = can('payroll.manage');
  const path = { orgId, userId };
  const load = useLoad<CoachPrivate>(() => api.GET('/v1/orgs/{orgId}/coaches/{userId}/private', { params: { path } }), [orgId, userId]);
  const [adding, setAdding] = useState(false);
  const [saved, setSaved] = useState(false);
  if (load.error) return <ErrorNote>{load.error}</ErrorNote>;
  if (!load.data) return <Loading />;
  const { rates, currency, notes } = load.data;
  const today = todayIn(timezone);
  const current = new Set(Object.keys(ROLE).map((role) => rates.find((r) => r.role === role && r.effectiveFrom <= today)?.id));

  return (
    <Card title="Pay and private notes">
      <p className="mb-4 text-sm text-muted">Only people whose role may see pay can see this. The coach cannot.</p>
      <div className="space-y-6">
        <section aria-label="Pay rates">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Pay rates</h3>
            {manage && (
              <Button small variant="secondary" onClick={() => setAdding(true)}>
                Add a rate
              </Button>
            )}
          </div>
          {rates.length === 0 && <p className="text-sm text-muted">No rate yet. Classes and appointments count for hours only until there is one.</p>}
          {rates.length > 0 && (
            <Table
              caption="Pay rates"
              head={
                <>
                  <Th>From</Th>
                  <Th>For</Th>
                  <Th>Rate</Th>
                  <Th>
                    <span className="sr-only">Actions</span>
                  </Th>
                </>
              }
            >
              {rates.map((r) => (
                <tr key={r.id}>
                  <Td>
                    {formatCalendarDate(r.effectiveFrom)} {current.has(r.id) && <Badge tone="good">Now</Badge>}
                  </Td>
                  <Td>{ROLE[r.role]}</Td>
                  <Td>
                    {formatMoney(r.amount, currency)} {BASIS[r.basis]}
                  </Td>
                  <Td>
                    {manage && r.removable && (
                      <ActionButton
                        variant="danger"
                        confirm={{ title: 'Remove this rate?', body: 'Work from that day on goes back to the rate before it. Closed pay periods do not change.', action: 'Remove rate' }}
                        onAction={async () => {
                          const result = await api.DELETE('/v1/orgs/{orgId}/coaches/{userId}/private/rates/{rateId}', { params: { path: { ...path, rateId: r.id } } });
                          if (!result.data) return errorMessage(result.error, 'Could not remove the rate');
                          load.set(result.data);
                        }}
                      >
                        Remove
                      </ActionButton>
                    )}
                  </Td>
                </tr>
              ))}
            </Table>
          )}
        </section>
        <section aria-label="Private notes">
          {manage ? (
            <Form
              submit="Save notes"
              onSubmit={async (form) => {
                setSaved(false);
                const result = await api.PUT('/v1/orgs/{orgId}/coaches/{userId}/private/notes', { params: { path }, body: { notes: String(form.get('notes') ?? '') } });
                const message = failure(result, 'Could not save the notes');
                if (message) return message;
                setSaved(true);
              }}
            >
              <Textarea label="Private notes" name="notes" rows={4} maxLength={5000} defaultValue={notes} />
              {saved && <Notice tone="success">Notes saved.</Notice>}
            </Form>
          ) : (
            <>
              <h3 className="text-sm font-semibold">Private notes</h3>
              <p className="mt-1 text-sm whitespace-pre-wrap">{notes || 'None'}</p>
            </>
          )}
        </section>
      </div>
      {adding && (
        <AddRate
          userId={userId}
          currency={currency}
          today={today}
          onClose={() => setAdding(false)}
          onAdded={(next) => {
            load.set(next);
            setAdding(false);
          }}
        />
      )}
    </Card>
  );
}

function AddRate({
  userId,
  currency,
  today,
  onClose,
  onAdded,
}: {
  userId: string;
  currency: string;
  today: string;
  onClose: () => void;
  onAdded: (next: CoachPrivate) => void;
}) {
  const { orgId } = useStaff();
  return (
    <Modal title="Add a pay rate" onClose={onClose}>
      <Form
        submit="Add rate"
        onCancel={onClose}
        onSubmit={async (form) => {
          const amount = parseMoney(String(form.get('amount') ?? ''), currency);
          if (amount === null) return `Enter an amount. ${moneyHint(currency)}.`;
          const result = await api.POST('/v1/orgs/{orgId}/coaches/{userId}/private/rates', {
            params: { path: { orgId, userId } },
            body: {
              role: oneOf(['lead', 'assistant', 'appointment'], form.get('role')) ?? 'lead',
              basis: oneOf(['class', 'hour', 'head'], form.get('basis')) ?? 'class',
              amount,
              effectiveFrom: text(form, 'effectiveFrom') ?? '',
            },
          });
          if (!result.data) return errorMessage(result.error, 'Could not add the rate');
          onAdded(result.data);
        }}
      >
        <Select label="For" name="role">
          <option value="lead">Leading a class</option>
          <option value="assistant">Assisting in a class</option>
          <option value="appointment">Appointments</option>
        </Select>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Amount" name="amount" inputMode="decimal" required hint={moneyHint(currency)} />
          <Select label="Paid" name="basis">
            <option value="class">Per class or appointment</option>
            <option value="hour">Per hour</option>
            <option value="head">Per person who came</option>
          </Select>
        </div>
        <Field label="From" name="effectiveFrom" type="date" required defaultValue={today} hint="Work before this day keeps the rate it had." />
      </Form>
    </Modal>
  );
}

/** Follow on from the last period with one of the same kind: a whole month after a month, else the same number of days. */
function nextPeriod(last: PayPeriod | undefined, today: string): { startsOn: string; endsOn: string } {
  const startsOn = last ? addDays(last.endsOn, 1) : `${today.slice(0, 7)}-01`;
  const monthEnd = addDays(`${addDays(`${startsOn.slice(0, 7)}-28`, 7).slice(0, 7)}-01`, -1);
  if (!last || (startsOn.endsWith('-01') && last.startsOn.endsWith('-01'))) return { startsOn, endsOn: monthEnd };
  return { startsOn, endsOn: addDays(startsOn, Math.round((Date.parse(last.endsOn) - Date.parse(last.startsOn)) / 86_400_000)) };
}

export function PayPeriods() {
  const { orgId, can, timezone } = useStaff();
  const [adding, setAdding] = useState(false);
  const periods = useLoad<PayPeriod[]>(() => api.GET('/v1/orgs/{orgId}/pay-periods', { params: { path: { orgId } } }), [orgId]);
  const next = nextPeriod(periods.data?.[0], todayIn(timezone));
  return (
    <Card
      title="Pay periods"
      actions={
        can('payroll.manage') &&
        periods.data && (
          <Button small onClick={() => setAdding(true)}>
            New period
          </Button>
        )
      }
    >
      <p className="mb-4 text-sm text-muted">
        Hours and pay come from the schedule and each coach’s rates. Review a period, correct it, close it, and export it for your payroll. OpenJim pays nobody.
      </p>
      <ErrorNote>{periods.error}</ErrorNote>
      {!periods.data && !periods.error && <Loading />}
      {periods.data?.length === 0 && <EmptyState title="No pay periods yet">Start one for this month, or for the weeks you pay by.</EmptyState>}
      {periods.data && periods.data.length > 0 && (
        <ul aria-label="Pay periods" className="divide-y divide-border text-sm">
          {periods.data.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
              <Link href={`/coaches/pay/${p.id}`} className="font-medium text-brand-ink underline">
                {formatDateRange(p.startsOn, p.endsOn)}
              </Link>
              {p.closedAt ? <Badge tone="good">Closed</Badge> : <Badge tone="info">Open</Badge>}
            </li>
          ))}
        </ul>
      )}
      {adding && (
        <Modal title="New pay period" onClose={() => setAdding(false)}>
          <Form
            submit="Create period"
            onCancel={() => setAdding(false)}
            onSubmit={async (form) => {
              const result = await api.POST('/v1/orgs/{orgId}/pay-periods', {
                params: { path: { orgId } },
                body: { startsOn: text(form, 'startsOn') ?? '', endsOn: text(form, 'endsOn') ?? '' },
              });
              const message = failure(result, 'Could not create the period');
              if (message) return message;
              setAdding(false);
              periods.reload();
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="First day" name="startsOn" type="date" required defaultValue={next.startsOn} />
              <Field label="Last day" name="endsOn" type="date" required defaultValue={next.endsOn} />
            </div>
          </Form>
        </Modal>
      )}
    </Card>
  );
}
