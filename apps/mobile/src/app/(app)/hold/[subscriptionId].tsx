import { HOLD_REASONS, type HoldReason } from '@openjim/contracts/memberships';
import { uuid } from 'expo';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { DateField } from '@/components/DateField';
import { Segments } from '@/components/Segments';
import { Button, Card, Choice, Empty, ErrorNotice, Field, Loading, Muted, Screen } from '@/components/ui';
import { toApiError, unwrap, type BillingSettings, type Subscription } from '@/lib/api';
import { dateIn, dayIn, dayTimeIn, money, shiftDay } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { theme } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { useQuery } from '@/lib/useQuery';

const reasons = Object.entries(HOLD_REASONS).map(([id, name]) => ({ id: id as HoldReason, name }));
/** Suggested to begin with; most people are away for about this long. */
const USUAL_DAYS = 14;

/** Put a membership on hold, or ask the gym to, as its rules allow. */
export default function HoldScreen() {
  const { subscriptionId } = useLocalSearchParams<{ subscriptionId: string }>();
  const { api } = useSession();
  const { orgId } = useGym();
  const router = useRouter();
  const leave = () => (router.canGoBack() ? router.back() : router.navigate('/membership'));
  const query = useQuery(`hold:${orgId}:${subscriptionId}`, async () => {
    const params = { params: { path: { orgId } } };
    const [subscriptions, settings] = await Promise.all([unwrap(api.GET('/v1/my/orgs/{orgId}/subscriptions', params)), unwrap(api.GET('/v1/my/orgs/{orgId}/billing-settings', params))]);
    return { sub: subscriptions.find((s) => s.id === subscriptionId), settings };
  });
  if (query.loading) return <Loading />;
  const { sub, settings } = query.data ?? {};
  if (!sub || !settings || sub.hold || settings.memberHolds === 'off') {
    return (
      <Screen>
        <ErrorNotice error={query.error} />
        {query.error ? null : <Empty title="This membership cannot be put on hold here">Ask at the front desk.</Empty>}
        <Button label="Back to membership" variant="secondary" onPress={leave} />
      </Screen>
    );
  }
  return <HoldForm sub={sub} settings={settings} onDone={leave} />;
}

function HoldForm({ sub, settings, onDone }: { sub: Subscription; settings: BillingSettings; onDone: () => void }) {
  const { api } = useSession();
  const { orgId } = useGym();
  const { busy, error, run } = useAction();
  const today = dayIn(new Date(), sub.timezone);
  const longest = settings.memberHoldMaxDays;
  const [startsOn, setStartsOn] = useState(today);
  const [endsOn, setEndsOn] = useState(shiftDay(today, Math.min(USUAL_DAYS, longest)));
  const [reason, setReason] = useState<HoldReason>('travel');
  const [note, setNote] = useState('');
  const [bookings, setBookings] = useState<'cancel' | 'keep'>();
  /** Kept until a definite answer, so that sending again after a lost one does not ask twice. */
  const requestId = useRef<string>(undefined);
  const asks = settings.memberHolds === 'request';
  const path = { orgId, subscriptionId: sub.id };
  const preview = useQuery(`hold-preview:${sub.id}:${startsOn}:${endsOn}`, () =>
    unwrap(api.GET('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/hold-preview', { params: { path, query: { startsOn, endsOn } } })),
  );
  const shown = preview.data;
  const one = shown?.bookings.length === 1;
  const undecided = !shown || (shown.bookings.length > 0 && !bookings);

  const start = (day: string) => {
    setStartsOn(day);
    // Keep the end within what the gym allows from the new first day.
    if (endsOn <= day) setEndsOn(shiftDay(day, 1));
    else if (endsOn > shiftDay(day, longest)) setEndsOn(shiftDay(day, longest));
  };
  const send = () =>
    run('hold', async () => {
      requestId.current ??= uuid.v4();
      try {
        await unwrap(
          api.POST('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/holds', {
            params: { path },
            body: { requestId: requestId.current, startsOn, endsOn, reason, ...(note.trim() ? { note: note.trim() } : {}), ...(shown?.bookings.length ? { bookings: bookings! } : {}) },
          }),
        );
      } catch (err) {
        const { status } = toApiError(err);
        if (status > 0 && status < 500) requestId.current = undefined;
        // Something may have been booked meanwhile.
        void preview.reload();
        throw err;
      }
      onDone();
    });

  return (
    <Screen>
      <Text accessibilityRole="header" style={styles.title}>
        {sub.planName}
      </Text>
      <DateField label="First day on hold" value={startsOn} today={today} min={today} max={shiftDay(today, 365)} onChange={start} />
      <DateField key={startsOn} label="Runs again on" value={endsOn} today={today} min={shiftDay(startsOn, 1)} max={shiftDay(startsOn, longest)} onChange={setEndsOn} />
      <Muted>At most {longest} days.</Muted>
      <Segments label="Reason" options={reasons} value={reason} onChange={setReason} />
      <Field label="Message to the gym (optional)" multiline maxLength={500} value={note} onChangeText={setNote} />
      <ErrorNotice error={preview.error} />
      {shown ? (
        <Card>
          <Text style={styles.text}>
            {shown.feeAmount > 0
              ? `${money(shown.feeAmount, shown.currency)} is charged when the hold begins, and again for every further ${shown.intervalCount === 1 ? shown.intervalUnit : `${shown.intervalCount} ${shown.intervalUnit}s`}.`
              : 'Nothing is charged while it lasts.'}
            {shown.periodEnd ? ` The time you have paid for then runs until ${dateIn(shown.periodEnd, shown.timezone)}.` : ''}
          </Text>
        </Card>
      ) : null}
      {shown && shown.bookings.length > 0 ? (
        <Card>
          <Text style={styles.label}>{one ? 'You have a booking in this time' : `You have ${shown.bookings.length} bookings in this time`}</Text>
          {shown.bookings.map((b) => (
            <Muted key={b.id}>
              {b.name}, {dayTimeIn(b.startsAt, b.timezone)}
              {b.waitlisted ? ' (waitlist)' : ''}
            </Muted>
          ))}
          <View accessibilityRole="radiogroup" style={styles.choices}>
            <Choice label={one ? 'Cancel it' : 'Cancel them'} selected={bookings === 'cancel'} onPress={() => setBookings('cancel')} />
            <Choice label={one ? 'Keep it' : 'Keep them'} detail="This membership pays for nothing while it is on hold" selected={bookings === 'keep'} onPress={() => setBookings('keep')} />
          </View>
        </Card>
      ) : null}
      <ErrorNotice error={error} />
      <Button label={asks ? 'Send request' : 'Put on hold'} busyLabel="Sending…" busy={busy === 'hold'} disabled={undecided} onPress={() => void send()} />
      {asks ? <Muted>The gym answers by email. Until then your membership runs as usual.</Muted> : null}
    </Screen>
  );
}

const { color, space, font } = theme;
const styles = StyleSheet.create({
  title: { fontSize: font.size.lg, fontWeight: '700', color: color.text },
  label: { fontSize: font.size.sm, fontWeight: '600', color: color.text },
  text: { fontSize: font.size.md, color: color.text, lineHeight: 21 },
  choices: { gap: space.sm },
});
