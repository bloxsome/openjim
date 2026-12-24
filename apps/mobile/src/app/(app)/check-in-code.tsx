import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Button, Card, ErrorNotice, Field, Loading, Muted, Notice, Row, Screen } from '@/components/ui';
import { canCheckIn, visitsOf, type Visit } from '@/lib/checkin';
import { classActions } from '@/lib/classActions';
import { dayTimeIn } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { useAction } from '@/lib/useAction';
import { useNow } from '@/lib/useNow';
import { useQuery } from '@/lib/useQuery';

/**
 * Checks in with the code shown at the gym: typed, or filled in by the link
 * behind the QR code of a poster or kiosk. Opened for one booking, or by that
 * link for whichever booking is open.
 */
export default function CheckInCodeScreen() {
  const params = useLocalSearchParams<{ code?: string; sessionId?: string; appointmentId?: string }>();
  const { api } = useSession();
  const { orgId, child } = useGym();
  const youAre = child ? `${child.firstName} is` : 'You are';
  const router = useRouter();
  const now = useNow(15_000);
  const [typed, setTyped] = useState<string>();
  const code = typed ?? params.code ?? '';
  const { busy, error, run } = useAction();
  const [done, setDone] = useState<string | null>(null);
  const actions = classActions(api, orgId);
  const query = useQuery(`checkin-code:${orgId}`, async () => {
    const [rules, booked] = await Promise.all([actions.checkinRules(), actions.visits()]);
    return { rules, visits: visitsOf(booked.reservations, booked.appointments) };
  });
  if (query.loading) return <Loading />;

  const { rules, visits = [] } = query.data ?? {};
  const wanted = (v: Visit) => ('sessionId' in v.target ? v.target.sessionId === params.sessionId : v.target.appointmentId === params.appointmentId);
  const open = rules ? visits.filter((v) => canCheckIn(v, v, rules, now) && ((!params.sessionId && !params.appointmentId) || wanted(v))) : [];
  const checkIn = (v: Visit) =>
    run(v.id, async () => {
      await actions.checkIn(v.target, code.trim());
      setDone(v.name);
      await query.reload();
    });

  if (done && open.length === 0) {
    return (
      <Screen>
        <Notice tone="success">{youAre} checked in to {done}.</Notice>
        <Button label="Done" onPress={() => router.navigate('/check-in')} />
      </Screen>
    );
  }
  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
      <ErrorNotice error={query.error} />
      {done ? <Notice tone="success">{youAre} checked in to {done}.</Notice> : null}
      {rules?.appCheckin === 'off' ? <Muted>This gym does not take check-ins from phones. Check in at the kiosk or the front desk.</Muted> : null}
      {open.length > 0 ? (
        <Field
          label="Check-in code"
          value={code}
          onChangeText={setTyped}
          maxLength={40}
          autoCapitalize="characters"
          autoCorrect={false}
          autoComplete="off"
          hint={
            rules?.appCheckin === 'kiosk_code'
              ? 'The number on the kiosk at the gym. It changes every minute. You can also scan the kiosk’s code with your phone’s camera.'
              : 'On the poster or the kiosk at the gym. You can also scan it with your phone’s camera.'
          }
        />
      ) : null}
      <ErrorNotice error={error} />
      {open.map((v) => (
        <Card key={v.id}>
          <Row label={v.name} value={dayTimeIn(v.startsAt, v.timezone)} />
          <Button
            label="Check in"
            busyLabel="Checking in…"
            accessibilityLabel={`Check in to ${v.name}`}
            busy={busy === v.id}
            disabled={busy !== null || code.trim() === ''}
            onPress={() => void checkIn(v)}
          />
        </Card>
      ))}
      {rules && rules.appCheckin !== 'off' && open.length === 0 ? <Muted>{child ? `${child.firstName} has` : 'You have'} no booking that is open for check-in now.</Muted> : null}
    </Screen>
  );
}
