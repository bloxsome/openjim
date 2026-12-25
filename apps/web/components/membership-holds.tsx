'use client';

import { HOLD_REASON_KEYS, HOLD_REASONS, type HoldReason } from '@openjim/contracts/memberships';
import Link from 'next/link';
import { useState } from 'react';
import { api, failure, type BillingSettings, type Hold, type HoldEntry, type HoldPreview, type Subscription } from '@/lib/api';
import { dayKey, formatDate, formatDayTime, formatMoney, text, todayIn } from '@/lib/format';
import { useLoad, useRequestId } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, Checkbox, ErrorNote, Field, Form, LoadError, Modal, Select, Table, Td, Textarea, Th } from '@/app/ui';
import { every, plusDays } from './memberships';
import { isOneOf } from './options';

type Bookings = 'cancel' | 'keep';

export const BookingList = ({ bookings }: { bookings: HoldPreview['bookings'] }) => (
  <ul className="max-h-40 space-y-1 overflow-y-auto text-sm">
    {bookings.map((b) => (
      <li key={b.id}>
        {b.name}, {formatDayTime(b.startsAt, b.timezone)}
        {b.waitlisted && <span className="text-muted"> (waitlist)</span>}
      </li>
    ))}
  </ul>
);

function BookingChoice({ bookings }: { bookings: HoldPreview['bookings'] }) {
  if (!bookings.length) return null;
  const one = bookings.length === 1;
  return (
    <fieldset className="space-y-2 rounded-md border border-border p-3">
      <legend className="px-1 text-sm font-medium">{one ? 'One booking in this time' : `${bookings.length} bookings in this time`}</legend>
      <BookingList bookings={bookings} />
      <Select label={one ? 'What happens to it' : 'What happens to them'} name="bookings" required defaultValue="" hint="The membership does not pay for a visit while it is on hold. Someone who keeps a booking needs another way to pay for it.">
        <option value="" disabled>
          Choose…
        </option>
        <option value="cancel">{one ? 'Cancel it' : 'Cancel them'}</option>
        <option value="keep">{one ? 'Keep it' : 'Keep them'}</option>
      </Select>
    </fieldset>
  );
}

function chosenBookings(form: FormData): Bookings | undefined {
  const chosen = text(form, 'bookings');
  return chosen === 'cancel' || chosen === 'keep' ? chosen : undefined;
}

function HoldEffect({ preview, waived = false, ends }: { preview: HoldPreview; waived?: boolean; ends: boolean }) {
  return (
    <p className="text-sm text-muted" data-testid="hold-effect">
      {preview.feeAmount > 0 && !waived
        ? `${formatMoney(preview.feeAmount, preview.currency)} is charged when the hold begins, and again for every further ${every(preview.intervalUnit, preview.intervalCount)}. `
        : 'Nothing is charged while it lasts. '}
      {preview.periodEnd ? `The time that is paid for then runs until ${formatDate(preview.periodEnd, preview.timezone)}.` : ends ? '' : 'The paid days that are left are added when it ends.'}
    </p>
  );
}

function useHoldPreview(orgId: string, sub: Subscription, member: boolean, dates: { startsOn: string; endsOn?: string | undefined } | null) {
  const params = { path: { orgId, subscriptionId: sub.id }, query: { startsOn: dates?.startsOn ?? '', ...(dates?.endsOn ? { endsOn: dates.endsOn } : {}) } };
  return useLoad<HoldPreview>(
    dates
      ? () => (member ? api.GET('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/hold-preview', { params }) : api.GET('/v1/orgs/{orgId}/subscriptions/{subscriptionId}/hold-preview', { params }))
      : null,
    [orgId, sub.id, member, dates?.startsOn, dates?.endsOn],
  );
}

/** Put a membership on hold. Members see what their gym allows: to ask, or to start one. */
function HoldDialog({ orgId, sub, member, onClose, onDone }: { orgId: string; sub: Subscription; member?: BillingSettings; onClose: () => void; onDone: () => void }) {
  const today = todayIn(sub.timezone);
  const [startsOn, setStartsOn] = useState(today);
  const [endsOn, setEndsOn] = useState('');
  const [waiveFee, setWaiveFee] = useState(false);
  const [reason, setReason] = useState<HoldReason>('travel');
  const request = useRequestId();
  const complete = startsOn && (endsOn || !member);
  const preview = useHoldPreview(orgId, sub, !!member, complete ? { startsOn, endsOn: endsOn || undefined } : null);
  const asks = member?.memberHolds === 'request';
  const path = { orgId, subscriptionId: sub.id };
  return (
    <Modal title={asks ? `Ask to put ${sub.planName} on hold` : `Put ${sub.planName} on hold`} onClose={onClose}>
      <Form
        submit={asks ? 'Send request' : 'Put on hold'}
        onCancel={onClose}
        disabled={!complete || !preview.data || preview.loading}
        onSubmit={async (form) => {
          const note = text(form, 'note');
          const bookings = chosenBookings(form);
          const body = {
            requestId: request.idFor(`${startsOn}/${endsOn}/${bookings}/${waiveFee}`),
            startsOn,
            reason,
            ...(endsOn ? { endsOn } : {}),
            ...(note ? { note } : {}),
            ...(bookings ? { bookings } : {}),
          };
          const result = member
            ? await api.POST('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/holds', { params: { path }, body })
            : await api.POST('/v1/orgs/{orgId}/subscriptions/{subscriptionId}/holds', { params: { path }, body: { ...body, waiveFee } });
          request.settle(result);
          const message = failure(result, 'Could not put the membership on hold');
          // Someone booked meanwhile: show it, so that it can be decided too.
          if (message) return preview.reload(), message;
          onDone();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="First day on hold" type="date" required min={today} max={plusDays(today, 365)} value={startsOn} onChange={(event) => setStartsOn(event.target.value)} />
          <Field
            label={member ? 'Runs again on' : 'Runs again on (optional)'}
            type="date"
            required={!!member}
            min={plusDays(startsOn || today, 1)}
            {...(member ? { max: plusDays(startsOn || today, member.memberHoldMaxDays) } : {})}
            value={endsOn}
            onChange={(event) => setEndsOn(event.target.value)}
            hint={member ? `At most ${member.memberHoldMaxDays} days` : 'Leave empty to end it yourself'}
          />
        </div>
        <Select label="Reason" name="reason" value={reason} onChange={(event) => isOneOf(HOLD_REASON_KEYS, event.target.value) && setReason(event.target.value)}>
          {Object.entries(HOLD_REASONS).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </Select>
        <Textarea label={member ? 'Message to the gym (optional)' : 'Note for staff (optional)'} name="note" rows={2} maxLength={500} />
        <ErrorNote>{preview.error}</ErrorNote>
        {preview.data && complete && (
          <>
            {!member && preview.data.feeAmount > 0 && <Checkbox label="Charge no fee for this hold" checked={waiveFee} onChange={(event) => setWaiveFee(event.target.checked)} />}
            <HoldEffect preview={preview.data} waived={waiveFee} ends={!!endsOn} />
            <BookingChoice bookings={preview.data.bookings} />
            {asks && <p className="text-sm text-muted">The gym answers by email. Until then your membership runs as usual.</p>}
          </>
        )}
      </Form>
    </Modal>
  );
}

function ChangeEndDialog({ orgId, sub, hold, onClose, onDone }: { orgId: string; sub: Subscription; hold: Hold; onClose: () => void; onDone: () => void }) {
  const [endsOn, setEndsOn] = useState(hold.endsAt ? dayKey(hold.endsAt, sub.timezone) : '');
  const startsOn = dayKey(hold.startsAt, sub.timezone);
  const today = todayIn(sub.timezone);
  const preview = useHoldPreview(orgId, sub, false, { startsOn, endsOn: endsOn || undefined });
  return (
    <Modal title="Change when the hold ends" onClose={onClose}>
      <Form
        submit="Save"
        onCancel={onClose}
        disabled={!preview.data || preview.loading}
        onSubmit={async (form) => {
          const bookings = chosenBookings(form);
          const result = await api.PATCH('/v1/orgs/{orgId}/holds/{holdId}', { params: { path: { orgId, holdId: hold.id } }, body: { endsOn: endsOn || null, ...(bookings ? { bookings } : {}) } });
          const message = failure(result, 'Could not change the hold');
          if (message) return preview.reload(), message;
          onDone();
        }}
      >
        <Field label="Runs again on (optional)" type="date" min={plusDays(startsOn > today ? startsOn : today, 1)} value={endsOn} onChange={(event) => setEndsOn(event.target.value)} hint="Leave empty to end it yourself" />
        <ErrorNote>{preview.error}</ErrorNote>
        {preview.data && (
          <>
            <HoldEffect preview={preview.data} ends={!!endsOn} />
            <BookingChoice bookings={preview.data.bookings} />
          </>
        )}
      </Form>
    </Modal>
  );
}

function ApproveDialog({ orgId, sub, hold, onClose, onDone }: { orgId: string; sub: Subscription; hold: Hold; onClose: () => void; onDone: () => void }) {
  const [waiveFee, setWaiveFee] = useState(false);
  const wanted = dayKey(hold.startsAt, sub.timezone);
  const today = todayIn(sub.timezone);
  const startsOn = wanted > today ? wanted : today;
  const preview = useHoldPreview(orgId, sub, false, { startsOn, endsOn: hold.endsAt ? dayKey(hold.endsAt, sub.timezone) : undefined });
  return (
    <Modal title="Approve this hold" onClose={onClose}>
      <Form
        submit="Approve"
        onCancel={onClose}
        disabled={!preview.data || preview.loading}
        onSubmit={async (form) => {
          const bookings = chosenBookings(form);
          const result = await api.POST('/v1/orgs/{orgId}/holds/{holdId}/approve', { params: { path: { orgId, holdId: hold.id } }, body: { waiveFee, ...(bookings ? { bookings } : {}) } });
          const message = failure(result, 'Could not approve the hold');
          if (message) return preview.reload(), message;
          onDone();
        }}
      >
        <p className="text-sm">
          {sub.planName} goes on hold {wanted > today ? `on ${formatDate(hold.startsAt, sub.timezone)}` : 'today'}, until {formatDate(hold.endsAt!, sub.timezone)}.
        </p>
        <HoldReason hold={hold} />
        <ErrorNote>{preview.error}</ErrorNote>
        {preview.data && (
          <>
            {preview.data.feeAmount > 0 && <Checkbox label="Charge no fee for this hold" checked={waiveFee} onChange={(event) => setWaiveFee(event.target.checked)} />}
            <HoldEffect preview={preview.data} waived={waiveFee} ends />
            <BookingChoice bookings={preview.data.bookings} />
          </>
        )}
      </Form>
    </Modal>
  );
}

const HoldReason = ({ hold }: { hold: Hold }) => (
  <p className="text-sm text-muted">
    {hold.reason && HOLD_REASONS[hold.reason]}
    {hold.note && `: “${hold.note}”`}
  </p>
);

const endQuestion = (sub: Subscription, hold: Hold) =>
  new Date(hold.startsAt) > new Date()
    ? { title: 'Call off the hold?', body: `${sub.planName} keeps running as if it had never been planned. Bookings that were canceled for it stay canceled.`, action: 'Call it off' }
    : { title: 'End the hold now?', body: `${sub.planName} runs again from now on, and the paid days that were left are added. Bookings that were canceled for it stay canceled.`, action: 'End the hold' };

/** What staff can do about a hold on this membership. */
export function StaffHoldActions({ orgId, sub, onChanged }: { orgId: string; sub: Subscription; onChanged: () => void }) {
  const [dialog, setDialog] = useState<'new' | 'end' | 'approve'>();
  const { hold } = sub;
  const close = () => setDialog(undefined);
  const done = () => (close(), onChanged());
  if (sub.kind !== 'recurring') return null;
  return (
    <>
      {!hold && (
        <Button small variant="secondary" onClick={() => setDialog('new')}>
          Put on hold
        </Button>
      )}
      {hold?.status === 'requested' && (
        <>
          <Button small onClick={() => setDialog('approve')}>
            Approve hold
          </Button>
          <ActionButton
            confirm={{ title: 'Decline the hold?', body: 'The membership runs on as usual, and the member is told by email.', action: 'Decline' }}
            onAction={async () => {
              const result = await api.POST('/v1/orgs/{orgId}/holds/{holdId}/decline', { params: { path: { orgId, holdId: hold.id } } });
              const message = failure(result, 'Could not decline the hold');
              if (message) return message;
              onChanged();
            }}
          >
            Decline hold
          </ActionButton>
        </>
      )}
      {hold && hold.status !== 'requested' && (
        <>
          <Button small variant="secondary" onClick={() => setDialog('end')}>
            Change hold
          </Button>
          <ActionButton
            confirm={endQuestion(sub, hold)}
            onAction={async () => {
              const result = await api.POST('/v1/orgs/{orgId}/holds/{holdId}/end', { params: { path: { orgId, holdId: hold.id } } });
              const message = failure(result, 'Could not end the hold');
              if (message) return message;
              onChanged();
            }}
          >
            End hold
          </ActionButton>
        </>
      )}
      {dialog === 'new' && <HoldDialog orgId={orgId} sub={sub} onClose={close} onDone={done} />}
      {dialog === 'end' && <ChangeEndDialog orgId={orgId} sub={sub} hold={hold!} onClose={close} onDone={done} />}
      {dialog === 'approve' && <ApproveDialog orgId={orgId} sub={sub} hold={hold!} onClose={close} onDone={done} />}
    </>
  );
}

/** What a member can do about a hold on their own membership. */
export function MemberHoldActions({ orgId, sub, settings, onChanged }: { orgId: string; sub: Subscription; settings: BillingSettings | undefined; onChanged: () => void }) {
  const [asking, setAsking] = useState(false);
  const { hold } = sub;
  if (!settings || settings.memberHolds === 'off') return null;
  if (!hold) {
    return (
      <>
        <Button small variant="secondary" onClick={() => setAsking(true)}>
          {settings.memberHolds === 'request' ? 'Ask for a hold' : 'Put on hold'}
        </Button>
        {asking && <HoldDialog orgId={orgId} sub={sub} member={settings} onClose={() => setAsking(false)} onDone={() => (setAsking(false), onChanged())} />}
      </>
    );
  }
  if (hold.status !== 'requested' && settings.memberHolds !== 'start') return null;
  return (
    <ActionButton
      confirm={hold.status === 'requested' ? { title: 'Withdraw your request?', body: 'Your membership runs on as usual.', action: 'Withdraw' } : endQuestion(sub, hold)}
      onAction={async () => {
        const result = await api.POST('/v1/my/orgs/{orgId}/holds/{holdId}/end', { params: { path: { orgId, holdId: hold.id } } });
        const message = failure(result, 'Could not end the hold');
        if (message) return message;
        onChanged();
      }}
    >
      {hold.status === 'requested' ? 'Withdraw request' : 'End hold'}
    </ActionButton>
  );
}

const HOLD_STATUS = { requested: ['warn', 'Asked for'], scheduled: ['info', 'To come'], active: ['info', 'On hold'] } as const;

/** Everyone on hold, with requests on top. Nothing at gyms without any. */
export function HoldsCard() {
  const { orgId, can } = useStaff();
  const read = can('billing.read');
  const holds = useLoad<HoldEntry[]>(read ? () => api.GET('/v1/orgs/{orgId}/holds', { params: { path: { orgId } } }) : null, [orgId, read]);
  if (!holds.error && !holds.data?.length) return null;
  return (
    <div className="mb-6">
      <Card title="Memberships on hold">
        <LoadError error={holds.error} onRetry={holds.reload} />
        {holds.data && (
          <Table
            caption="Memberships on hold"
            head={
              <>
                <Th>Person</Th>
                <Th>Membership</Th>
                <Th>Dates</Th>
                <Th>Reason</Th>
                <Th>Status</Th>
              </>
            }
          >
            {holds.data.map((h) => {
              const [tone, label] = HOLD_STATUS[h.status as keyof typeof HOLD_STATUS];
              return (
                <tr key={h.id}>
                  <Td>
                    <Link href={`/people/${h.person.id}?tab=memberships`} className="font-medium text-brand underline">
                      {h.person.firstName} {h.person.lastName}
                    </Link>
                  </Td>
                  <Td>{h.planName}</Td>
                  <Td>
                    {formatDate(h.startsAt, h.timezone)} {h.endsAt ? `to ${formatDate(h.endsAt, h.timezone)}` : 'until ended'}
                  </Td>
                  <Td>{HOLD_REASONS[h.reason]}</Td>
                  <Td>
                    <Badge tone={tone}>{label}</Badge>
                  </Td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
    </div>
  );
}
