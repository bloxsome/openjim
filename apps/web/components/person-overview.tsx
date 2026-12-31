'use client';

import { CalendarCheck, MessageSquare, Tag } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { api, type Checkin, type Document, type Family, type Invoice, type Location, type Person, type Signature, type Subscription } from '@/lib/api';
import { dayKey, formatDate, formatDateTime, formatMoney, fullName, todayIn } from '@/lib/format';
import { useLoad, type Loaded } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Button, ErrorNote, Skeleton } from '@/app/ui';
import { subscriptionCredits, SubscriptionStatus } from './billing';
import { CheckInButton } from './checkin';
import { FamilyCard } from './family';
import { guardiansFor } from './family-data';
import { membershipOutlook } from './memberships';

type Section = 'memberships' | 'invoices' | 'waivers' | 'checkins' | 'messages';
type FactTone = 'bad' | 'warn' | undefined;

const tones = { bad: 'text-danger', warn: 'text-warning' };

/** One thing staff need to know about a person before they act, with the way to the section that holds the rest. */
function Fact({
  label,
  value,
  tone,
  detail,
  loading,
  error,
  open,
  onOpen,
}: {
  label: string;
  value: ReactNode;
  tone?: FactTone;
  detail?: ReactNode;
  loading: boolean;
  error?: string;
  open: string;
  onOpen: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-col bg-surface p-4 sm:p-5">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="mt-1 flex min-w-0 flex-1 flex-col">
        {error ? (
          <ErrorNote>{error}</ErrorNote>
        ) : loading ? (
          <div className="space-y-2 py-1">
            <Skeleton className="h-6 w-32" />
            <Skeleton className="h-4 w-40" />
          </div>
        ) : (
          <>
            <p className={`font-display text-lg leading-tight break-words sm:text-xl ${tone ? tones[tone] : ''}`}>{value}</p>
            {detail && <div className="mt-1 space-y-0.5 text-sm text-muted">{detail}</div>}
          </>
        )}
        <div className="mt-auto pt-3">
          <button type="button" onClick={onOpen} className="rounded-md text-sm font-semibold text-brand-ink hover:underline coarse:min-h-11">
            {open}
          </button>
        </div>
      </dd>
    </div>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * The first thing shown about a person: what they have, what they owe, whether
 * they have signed, when they last came, and the three things staff do most.
 * Everything is read from the endpoints the other tabs already use.
 */
export function PersonOverview({
  person,
  family,
  onChanged,
  onOpen,
  onSell,
  onMessage,
}: {
  person: Person;
  family: Loaded<Family | null>;
  onChanged: () => void;
  onOpen: (section: Section) => void;
  onSell: () => void;
  onMessage: () => void;
}) {
  const { orgId, can, timezone } = useStaff();
  const path = { orgId, personId: person.id };
  const billing = can('billing.read');
  const desk = can('attendance.manage');
  const [checkedIn, setCheckedIn] = useState(false);

  const subs = useLoad<Subscription[]>(billing ? () => api.GET('/v1/orgs/{orgId}/people/{personId}/subscriptions', { params: { path } }) : null, [orgId, person.id, billing]);
  const invoices = useLoad<Invoice[]>(billing ? () => api.GET('/v1/orgs/{orgId}/people/{personId}/invoices', { params: { path } }) : null, [orgId, person.id, billing]);
  const documents = useLoad<Document[]>(() => api.GET('/v1/orgs/{orgId}/documents', { params: { path: { orgId } } }), [orgId]);
  const signatures = useLoad<Signature[]>(() => api.GET('/v1/orgs/{orgId}/people/{personId}/signatures', { params: { path } }), [orgId, person.id]);
  const checkins = useLoad<Checkin[]>(() => api.GET('/v1/orgs/{orgId}/people/{personId}/checkins', { params: { path } }), [orgId, person.id]);
  const locations = useLoad<Location[]>(() => api.GET('/v1/orgs/{orgId}/locations', { params: { path: { orgId } } }), [orgId]);

  // Membership: what is running now; a pack that ran out or a canceled plan is history.
  const current = (subs.data ?? []).filter((s) => s.status === 'active' || s.status === 'past_due');
  const first = current[0];
  const pastDue = current.some((s) => s.status === 'past_due');

  // Balance: open invoices this person is the one to pay.
  const owed = (invoices.data ?? []).filter((i) => i.status === 'open' && (i.payer?.personId ?? i.personId) === person.id);
  const failed = owed.filter((i) => i.attemptCount > 0).length;
  const owedTotal = owed.reduce((sum, i) => sum + i.amount, 0);
  const lastPaid = (invoices.data ?? [])
    .filter((i) => i.paidAt)
    .map((i) => i.paidAt!)
    .sort()
    .at(-1);

  // Waivers: the same rule as the Waivers tab. What a guardian signed counts only for a child.
  const isChild = guardiansFor(family.data, person.id).length > 0;
  const active = (documents.data ?? []).filter((d) => d.active);
  const signed = (doc: Document) => (signatures.data ?? []).some((s) => s.documentId === doc.id && s.version === doc.version && (!s.byGuardian || isChild));
  const unsigned = active.filter((d) => !signed(d));
  const mustSign = unsigned.filter((d) => d.required);

  // Last visit.
  const last = [...(checkins.data ?? [])].sort((a, b) => b.checkedInAt.localeCompare(a.checkedInAt))[0];
  const place = last ? locations.data?.find((l) => l.id === last.locationId) : undefined;
  const zone = place?.timezone ?? timezone;
  const ago = last ? daysBetween(dayKey(last.checkedInAt, zone), todayIn(zone)) : 0;
  const onlyLocation = locations.data?.length === 1 ? locations.data[0] : undefined;

  const facts = billing ? 4 : 2;
  const actions = desk || can('billing.manage') || can('message.send');

  return (
    <div className="space-y-6">
      {actions && (
        <div className="flex flex-wrap items-start gap-2">
          {desk &&
            (onlyLocation ? (
              <CheckInButton
                target={{ personId: person.id, locationId: onlyLocation.id }}
                name={fullName(person)}
                small={false}
                onDone={() => {
                  setCheckedIn(true);
                  checkins.reload();
                }}
              />
            ) : (
              <Button onClick={() => onOpen('checkins')}>
                <CalendarCheck aria-hidden size={18} strokeWidth={1.75} />
                Check in
              </Button>
            ))}
          {can('billing.manage') && (
            <Button variant="secondary" onClick={onSell}>
              <Tag aria-hidden size={18} strokeWidth={1.75} />
              Sell a plan
            </Button>
          )}
          {can('message.send') && (
            <Button variant="secondary" onClick={onMessage}>
              <MessageSquare aria-hidden size={18} strokeWidth={1.75} />
              Message
            </Button>
          )}
          {checkedIn && (
            <p role="status" className="oj-fade self-center text-sm font-medium text-success">
              {person.firstName} is checked in to open gym{onlyLocation ? ` at ${onlyLocation.name}` : ''}.
            </p>
          )}
        </div>
      )}

      <dl className={`grid gap-px overflow-hidden rounded-xl border border-border bg-border grid-cols-2 ${facts === 4 ? 'lg:grid-cols-4' : ''}`}>
        {billing && (
          <Fact
            label="Membership"
            loading={!subs.data}
            error={subs.error}
            value={first ? first.planName : 'No membership'}
            tone={pastDue ? 'bad' : undefined}
            detail={
              first ? (
                <>
                  {(first.status !== 'active' || first.hold || first.cancelAtPeriodEnd || new Date(first.startedAt) > new Date()) && (
                    <p>
                      <SubscriptionStatus subscription={first} />
                    </p>
                  )}
                  <p>
                    {membershipOutlook(first).at(-1)}
                    {first.creditsRemaining !== null && `, ${subscriptionCredits(first)}`}
                  </p>
                  {current.length > 1 && <p>and {plural(current.length - 1, 'other plan')}</p>}
                </>
              ) : (subs.data?.length ?? 0) > 0 ? (
                'Earlier plans have ended.'
              ) : (
                'Nothing has been sold to them yet.'
              )
            }
            open="See memberships"
            onOpen={() => onOpen('memberships')}
          />
        )}
        {billing && (
          <Fact
            label="Balance"
            loading={!invoices.data}
            error={invoices.error}
            value={owed.length > 0 ? `${formatMoney(owedTotal, owed[0]!.currency)} owed` : 'Nothing owed'}
            tone={owed.length === 0 ? undefined : failed > 0 ? 'bad' : 'warn'}
            detail={
              owed.length > 0
                ? `${plural(owed.length, 'open invoice')}${failed > 0 ? `, ${failed === owed.length ? 'payment failed' : `payment failed on ${failed}`}` : ''}`
                : lastPaid
                  ? `Last paid ${formatDate(lastPaid, timezone)}`
                  : 'No invoices yet'
            }
            open="See invoices"
            onOpen={() => onOpen('invoices')}
          />
        )}
        <Fact
          label="Waivers"
          loading={!documents.data || !signatures.data || family.data === undefined}
          error={documents.error ?? signatures.error ?? family.error}
          value={active.length === 0 ? 'None to sign' : mustSign.length > 0 ? `${mustSign.length} to sign` : 'Signed'}
          tone={mustSign.length > 0 ? 'warn' : undefined}
          detail={
            active.length === 0
              ? 'The gym has no active waiver.'
              : mustSign.length > 0
                ? mustSign.map((d) => d.name).join(', ')
                : unsigned.length > 0
                  ? `All that are required. ${plural(unsigned.length, 'optional one')} not signed.`
                  : active.length === 1
                    ? active[0]!.name
                    : `All ${active.length} current waivers`
          }
          open="See waivers"
          onOpen={() => onOpen('waivers')}
        />
        <Fact
          label="Last visit"
          loading={!checkins.data}
          error={checkins.error}
          value={!last ? 'No visits yet' : ago <= 0 ? 'Today' : ago === 1 ? 'Yesterday' : `${ago} days ago`}
          detail={
            last && (
              <>
                <p>{formatDateTime(last.checkedInAt, zone)}</p>
                <p>
                  {last.sessionId ? 'Class' : last.appointmentId ? 'Appointment' : 'Open gym'}
                  {place && `, ${place.name}`}
                </p>
              </>
            )
          }
          open="See check-ins"
          onOpen={() => onOpen('checkins')}
        />
      </dl>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <section>
          <h2 className="font-display text-lg">Notes</h2>
          {person.notes ? (
            <p className="mt-2 max-w-prose text-sm break-words whitespace-pre-wrap">{person.notes}</p>
          ) : (
            <p className="mt-2 text-sm text-muted">
              {can('people.manage') ? 'Nothing written down. Use “Edit details” to add what the team should know.' : 'Nothing written down.'}
            </p>
          )}
        </section>
        <FamilyCard person={person} family={family} onChanged={onChanged} />
      </div>
    </div>
  );
}
