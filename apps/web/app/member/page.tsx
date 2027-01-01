'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { subscriptionCredits, SubscriptionStatus } from '@/components/billing';
import { MyAppointments, useMyAppointmentTypes } from '@/components/member-appointments';
import { api, type MyReservation, type MyTraining, type MyWorkout, type PublicCoach, type Subscription } from '@/lib/api';
import { useLoad } from '@/lib/hooks';
import { useMembership } from '@/lib/session';
import { Card, ErrorNote, LinkButton, Loading } from '../ui';
import { BookByDay, UpcomingClasses } from './classes';
import { isCurrent, usePaidFor } from './current-memberships';
import { WaiversToBook } from './waivers';

/**
 * The start page of a member: what is booked, and booking more. Membership and billing were once part of it. Links made then
 * go on to their own page: to the plans, from the mobile app to save a card (`gym`), and back from the provider's form (`setup`).
 */
export default function MemberHome() {
  const router = useRouter();
  const [here, setHere] = useState(false);
  useEffect(() => {
    const { search, hash } = window.location;
    const query = new URLSearchParams(search);
    if (hash === '#buy-a-plan' || query.has('gym') || query.has('setup')) router.replace(`/member/membership${search}${hash}`);
    else setHere(true);
  }, [router]);
  return here ? <Schedule /> : <Loading />;
}

function Schedule() {
  const { orgId } = useMembership();
  const path = { orgId };
  const [tick, setTick] = useState(0);
  const subscriptions = useLoad<Subscription[]>(() => api.GET('/v1/my/orgs/{orgId}/subscriptions', { params: { path } }), [orgId]);
  const reservations = useLoad<MyReservation[]>(() => api.GET('/v1/my/orgs/{orgId}/reservations', { params: { path } }), [orgId]);
  const coaches = useLoad<PublicCoach[]>(() => api.GET('/v1/my/orgs/{orgId}/coaches', { params: { path } }), [orgId]);
  const types = useMyAppointmentTypes();
  const current = subscriptions.data?.filter(isCurrent);
  const refresh = () => {
    reservations.reload();
    subscriptions.reload();
    setTick((t) => t + 1);
  };

  return (
    <div className="space-y-6">
      <WaiversToBook />
      <ErrorNote>{subscriptions.error}</ErrorNote>
      <MembershipNeeds current={current} />
      {/* On a wide screen booking stands beside what is booked; on a phone it comes right after. */}
      <div className="space-y-6 lg:grid lg:grid-cols-[22rem_minmax(0,1fr)] lg:grid-rows-[auto_1fr] lg:items-start lg:gap-6 lg:space-y-0">
        <div className="space-y-6">
          <UpcomingClasses reservations={reservations} coaches={coaches.data} onChanged={refresh} />
          <MyAppointments types={types.data ?? []} onChanged={refresh} />
        </div>
        <div className="lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <BookByDay
            reservations={reservations.data}
            coaches={coaches.data}
            tick={tick}
            actions={
              !!types.data?.length && (
                <LinkButton small href="/member/appointments">
                  Book with a coach
                </LinkButton>
              )
            }
            onChanged={refresh}
          />
        </div>
        <div className="space-y-6">
          <TodaysWorkout orgId={orgId} />
          {!!current?.length && <MembershipSummary current={current} />}
        </div>
      </div>
    </div>
  );
}

/** What stands between them and booking: no membership, or one with a payment that failed. */
function MembershipNeeds({ current }: { current: Subscription[] | undefined }) {
  const { child, mayPay } = useMembership();
  const paidFor = usePaidFor();
  const overdue = [...(current ?? []), ...(paidFor.data ?? [])].find((s) => s.status === 'past_due');
  return (
    <>
      {overdue && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/35 bg-danger-soft p-4 text-sm text-danger">
          <p className="min-w-0 font-medium">A payment for {current?.includes(overdue) ? overdue.planName : `${overdue.personName}’s ${overdue.planName}`} failed.</p>
          <LinkButton small href="/member/membership">
            See membership
          </LinkButton>
        </div>
      )}
      {current?.length === 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface p-4 shadow-sm sm:px-6">
          <p className="min-w-0 text-sm">
            {child ? `${child.firstName} has` : 'You have'} no active membership or class pack. {mayPay ? 'With one you can book classes.' : 'Ask the gym about one.'}
          </p>
          {mayPay && (
            <LinkButton variant="primary" href="/member/membership#buy-a-plan">
              Buy a plan
            </LinkButton>
          )}
        </div>
      )}
    </>
  );
}

function MembershipSummary({ current }: { current: Subscription[] }) {
  const { child } = useMembership();
  return (
    <Card title={child ? `${child.firstName}’s membership` : 'Membership'}>
      <ul className="space-y-3 text-sm">
        {current.map((sub) => (
          <li key={sub.id}>
            <span className="font-semibold">{sub.planName}</span> <SubscriptionStatus subscription={sub} />
            <span className="block text-muted">Credits: {subscriptionCredits(sub)}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-sm">
        <Link href="/member/membership" className="font-semibold text-brand-ink underline">
          Plans, cards and invoices
        </Link>
      </p>
    </Card>
  );
}

/** Nothing at gyms that do not publish workouts, or on days without one. */
function TodaysWorkout({ orgId }: { orgId: string }) {
  const path = { orgId };
  const training = useLoad<MyTraining>(() => api.GET('/v1/my/orgs/{orgId}/training', { params: { path } }), [orgId]);
  const today = training.data?.today;
  const workouts = useLoad<MyWorkout[]>(
    today ? () => api.GET('/v1/my/orgs/{orgId}/workouts', { params: { path, query: { from: today, to: today } } }) : null,
    [orgId, today],
  );
  if (!workouts.data?.length) return null;
  return (
    <Card title="Today’s workout">
      <ul className="space-y-3">
        {workouts.data.map((w) => (
          <li key={w.id}>
            <Link href="/member/workouts" className="font-semibold text-brand-ink underline">
              {w.title}
            </Link>
            <span className="block text-sm text-muted">{[w.program.name, ...w.parts.map((p) => p.title)].join(', ')}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
