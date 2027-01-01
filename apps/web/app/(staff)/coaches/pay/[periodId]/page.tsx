'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { BASIS } from '@/components/coach-pay';
import { api, errorMessage, failure, newRequestId, type Coach, type PayReport } from '@/lib/api';
import { formatDateRange, formatDayTime, formatHours, formatMoney, moneyHint, parseMoney, text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, Checkbox, EmptyState, ErrorNote, Field, Form, Loading, Modal, Notice, PageHeader, RowLink, Select, Table, Td, Th } from '../../../../ui';

export default function PayPeriodPage() {
  const { periodId } = useParams<{ periodId: string }>();
  const { orgId, can } = useStaff();
  const router = useRouter();
  const path = { orgId, periodId };
  const [dialog, setDialog] = useState<'correct' | 'close'>();
  const load = useLoad<PayReport>(() => api.GET('/v1/orgs/{orgId}/pay-periods/{periodId}', { params: { path } }), [orgId, periodId]);
  if (load.error) return <ErrorNote>{load.error}</ErrorNote>;
  if (!load.data) return <Loading />;
  const { period, lines, corrections } = load.data;
  const manage = can('payroll.manage') && !period.closedAt;
  const done = (report: PayReport) => {
    load.set(report);
    setDialog(undefined);
  };

  return (
    <>
      <p className="mb-2 text-sm">
        <Link href="/coaches?tab=pay" className="text-brand-ink underline">
          ← Pay periods
        </Link>
      </p>
      <PageHeader
        title={formatDateRange(period.startsOn, period.endsOn)}
        subtitle={period.closedAt ? 'Closed. These figures no longer change.' : 'Open. Figures follow the schedule and count classes and appointments that are over.'}
        actions={
          manage && (
            <>
              <Button variant="secondary" onClick={() => setDialog('correct')}>
                Add a correction
              </Button>
              <Button onClick={() => setDialog('close')}>Close period</Button>
            </>
          )
        }
      />
      <div className="space-y-6">
        <Warnings report={load.data} />
        <Totals report={load.data} />
        {lines.length + corrections.length > 0 && <OneByOne report={load.data} />}
        {manage && corrections.length === 0 && (
          <ActionButton
            variant="danger"
            confirm={{ title: 'Remove this period?', body: 'Nothing else changes: classes, coaches and rates stay as they are.', action: 'Remove period' }}
            onAction={async () => {
              const result = await api.DELETE('/v1/orgs/{orgId}/pay-periods/{periodId}', { params: { path } });
              const message = failure(result, 'Could not remove the period');
              if (message) return message;
              router.push('/coaches?tab=pay');
            }}
          >
            Remove period
          </ActionButton>
        )}
      </div>
      {dialog === 'correct' && (
        <CorrectionDialog
          report={load.data}
          onClose={() => {
            setDialog(undefined);
            load.reload();
          }}
          onDone={done}
        />
      )}
      {dialog === 'close' && (
        <CloseDialog report={load.data} onClose={() => setDialog(undefined)} onDone={done} />
      )}
    </>
  );
}

const sum = (totals: PayReport['totals'], of: 'classes' | 'minutes' | 'amount') => totals.reduce((n, t) => n + t[of], 0);
const unratedIn = (totals: PayReport['totals']) => totals.filter((t) => t.unrated > 0);
const exportLink = (period: PayReport['period'], orgId: string, view: 'coaches' | 'classes') => `/v1/orgs/${orgId}/pay-periods/${period.id}/export.csv?view=${view}`;

/** What stands in the way of paying everyone the right amount. */
function Warnings({ report: { period, totals, uncoached } }: { report: PayReport }) {
  const unrated = unratedIn(totals);
  return (
    <>
      {!period.closedAt && unrated.length > 0 && (
        <Notice tone="warning">
          {unrated.map((t) => t.coachName).join(', ')} {unrated.length === 1 ? 'has' : 'have'} classes or appointments without a pay rate, which count for hours only. Set rates on their page.
        </Notice>
      )}
      {uncoached.length > 0 && (
        <Notice tone="warning">
          {uncoached.length === 1 ? 'One class has' : `${uncoached.length} classes have`} nobody on record as coach, so {uncoached.length === 1 ? 'it is' : 'they are'} in nobody’s hours. Put
          right who taught {uncoached.length === 1 ? 'it' : 'them'}:
          <ul className="mt-1 max-h-40 overflow-y-auto">
            {uncoached.map((u) => (
              <li key={u.sessionId}>
                <RowLink href={`/schedule/sessions/${u.sessionId}`} className="underline">
                  {u.className}
                </RowLink>
                , {formatDayTime(u.startsAt, u.timezone)}
              </li>
            ))}
          </ul>
        </Notice>
      )}
    </>
  );
}

function Totals({ report: { period, totals } }: { report: PayReport }) {
  const { orgId } = useStaff();
  const money = (minor: number) => formatMoney(minor, period.currency);
  return (
    <Card
      title="Totals"
      actions={
        totals.length > 0 && (
          <a href={exportLink(period, orgId, 'coaches')} className="rounded-md border border-border px-2.5 py-1 text-sm font-medium hover:bg-background">
            Export totals (CSV)
          </a>
        )
      }
    >
      {totals.length === 0 ? (
        <EmptyState title="Nothing to pay yet">Classes and appointments appear here once they are over.</EmptyState>
      ) : (
        <Table
          caption="Totals"
          head={
            <>
              <Th>Coach</Th>
              <Th>Classes and appointments</Th>
              <Th>Hours</Th>
              <Th>For these</Th>
              <Th>Corrections</Th>
              <Th>Total</Th>
            </>
          }
        >
          {totals.map((t) => (
            <tr key={t.userId}>
              <Td className="font-medium">{t.coachName}</Td>
              <Td>{t.classes}</Td>
              <Td>{formatHours(t.minutes)}</Td>
              <Td>{money(t.classAmount)}</Td>
              <Td>{t.correctionAmount === 0 ? '—' : money(t.correctionAmount)}</Td>
              <Td className="font-medium">{money(t.amount)}</Td>
            </tr>
          ))}
          {totals.length > 1 && (
            <tr className="font-semibold">
              <Td>Everyone</Td>
              <Td>{sum(totals, 'classes')}</Td>
              <Td>{formatHours(sum(totals, 'minutes'))}</Td>
              <Td />
              <Td />
              <Td>{money(sum(totals, 'amount'))}</Td>
            </tr>
          )}
        </Table>
      )}
    </Card>
  );
}

/** Every class, appointment and correction of the period, for everyone or for one coach. */
function OneByOne({ report: { period, totals, lines, corrections } }: { report: PayReport }) {
  const { orgId } = useStaff();
  const [coachId, setCoachId] = useState('');
  const money = (minor: number) => formatMoney(minor, period.currency);
  const shown = lines.filter((l) => !coachId || l.userId === coachId);
  const shownCorrections = corrections.filter((c) => !coachId || c.userId === coachId);
  return (
    <Card
      title="One by one"
      actions={
        <a href={exportLink(period, orgId, 'classes')} className="rounded-md border border-border px-2.5 py-1 text-sm font-medium hover:bg-background">
          Export the list (CSV)
        </a>
      }
    >
      {totals.length > 1 && (
        <div className="mb-4 max-w-xs">
          <Select label="Coach" value={coachId} onChange={(event) => setCoachId(event.target.value)}>
            <option value="">Everyone</option>
            {totals.map((t) => (
              <option key={t.userId} value={t.userId}>
                {t.coachName}
              </option>
            ))}
          </Select>
        </div>
      )}
      <Table
        caption="Classes and appointments"
        head={
          <>
            <Th>What</Th>
            <Th>Coach</Th>
            <Th>Hours</Th>
            <Th>Came</Th>
            <Th>Rate</Th>
            <Th>Amount</Th>
          </>
        }
      >
        {shown.map((l) => (
          <tr key={l.sessionId + l.userId}>
            <Td>
              <RowLink href={l.role === 'appointment' ? `/appointments?open=${l.sessionId}` : `/schedule/sessions/${l.sessionId}`} className="font-medium text-brand-ink underline">
                {l.className}
              </RowLink>
              <span className="block text-xs text-muted">
                {formatDayTime(l.startsAt, l.timezone)}, {l.location}
              </span>
            </Td>
            <Td>
              {l.coachName}
              {l.role === 'assistant' && <span className="text-muted"> (assisting)</span>}
            </Td>
            <Td>{formatHours(l.minutes)}</Td>
            <Td>{l.attended}</Td>
            <Td>{l.basis && l.rate !== null ? `${money(l.rate)} ${BASIS[l.basis]}` : <Badge tone="warn">No rate</Badge>}</Td>
            <Td>{l.amount === null ? '—' : money(l.amount)}</Td>
          </tr>
        ))}
        {shownCorrections.map((c) => (
          <tr key={c.id}>
            <Td>
              <span className="font-medium">Correction</span>
              <span className="block text-xs text-muted">{c.reason}</span>
            </Td>
            <Td>{c.coachName}</Td>
            <Td>{c.minutes ? formatHours(c.minutes) : '—'}</Td>
            <Td>—</Td>
            <Td>—</Td>
            <Td>{c.amount ? money(c.amount) : '—'}</Td>
          </tr>
        ))}
      </Table>
    </Card>
  );
}

function CloseDialog({ report: { period, totals }, onClose, onDone }: { report: PayReport; onClose: () => void; onDone: (report: PayReport) => void }) {
  const { orgId } = useStaff();
  const unrated = unratedIn(totals);
  return (
    <Modal title="Close this period?" onClose={onClose}>
      <Form
        submit="Close period"
        onCancel={onClose}
        onSubmit={async (form) => {
          const result = await api.POST('/v1/orgs/{orgId}/pay-periods/{periodId}/close', {
            params: { path: { orgId, periodId: period.id } },
            body: { allowMissingRates: form.get('allowMissingRates') === 'on' },
          });
          if (!result.data) return errorMessage(result.error, 'Could not close the period');
          onDone(result.data);
        }}
      >
        <p className="text-sm">Every line is fixed as it is now: {formatMoney(sum(totals, 'amount'), period.currency)} in total. The period cannot be opened again. Later corrections go into the next one.</p>
        {unrated.length > 0 && <Checkbox name="allowMissingRates" required label={`Close without a pay rate for ${unrated.map((t) => t.coachName).join(', ')}`} />}
      </Form>
    </Modal>
  );
}

function CorrectionDialog({ report, onClose, onDone }: { report: PayReport; onClose: () => void; onDone: (report: PayReport) => void }) {
  const { orgId, can } = useStaff();
  const [requestId] = useState(newRequestId);
  const read = can('member.read');
  const coaches = useLoad<Coach[]>(read ? () => api.GET('/v1/orgs/{orgId}/coaches', { params: { path: { orgId } } }) : null, [orgId, read]);
  const names = new Map([...report.totals.map((t) => [t.userId, t.coachName] as const), ...(coaches.data ?? []).map((c) => [c.userId, c.name] as const)]);
  const { currency } = report.period;
  return (
    <Modal title="Add a correction" onClose={onClose}>
      <Form
        submit="Add correction"
        onCancel={onClose}
        onSubmit={async (form) => {
          const sign = form.get('direction') === 'less' ? -1 : 1;
          const amount = parseMoney(String(form.get('amount') || '0'), currency);
          const hours = Number(form.get('hours') || 0);
          if (amount === null) return `Enter an amount. ${moneyHint(currency)}.`;
          if (!Number.isFinite(hours) || hours < 0) return 'Enter the hours as a number, such as 1.5.';
          if (!amount && !hours) return 'Enter hours, an amount, or both.';
          const result = await api.POST('/v1/orgs/{orgId}/pay-periods/{periodId}/corrections', {
            params: { path: { orgId, periodId: report.period.id } },
            body: { requestId, userId: text(form, 'userId') ?? '', minutes: sign * Math.round(hours * 60), amount: sign * amount, reason: text(form, 'reason') ?? '' },
          });
          if (!result.data) return errorMessage(result.error, 'Could not add the correction');
          onDone(result.data);
        }}
      >
        <Select label="Coach" name="userId" required>
          {[...names].map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </Select>
        <fieldset className="flex gap-4 text-sm">
          <legend className="sr-only">Add or take away</legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="direction" value="more" defaultChecked className="accent-(--oj-brand)" /> Add
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="direction" value="less" className="accent-(--oj-brand)" /> Take away
          </label>
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Hours" name="hours" type="number" step="0.01" min={0} max={1000} />
          <Field label="Amount" name="amount" inputMode="decimal" hint={moneyHint(currency)} />
        </div>
        <Field label="Reason" name="reason" required maxLength={300} hint="Shown in the report and the export. Corrections stay on record; to undo one, enter its opposite." />
      </Form>
    </Modal>
  );
}
