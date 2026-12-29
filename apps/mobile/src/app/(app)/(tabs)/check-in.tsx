import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { CheckinCode } from '@/components/CheckinCode';
import { Badge, Button, Card, ErrorNotice, Loading, Muted, Notice, Screen, SectionTitle } from '@/components/ui';
import { canCheckIn, checkinOpensAt, checkinOpensLabel, needsGymCode, visitsOf, type Visit } from '@/lib/checkin';
import { useCheckinCredential } from '@/lib/checkinCredential';
import { classActions } from '@/lib/classActions';
import { dayTimeIn } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { makeStyles } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { useNow } from '@/lib/useNow';
import { useQuery } from '@/lib/useQuery';

const DAY_MS = 86_400_000;

export default function CheckInScreen() {
  const styles = useStyles();
  const { api } = useSession();
  const { gym, orgId, child } = useGym();
  const router = useRouter();
  const now = useNow(15_000);
  const { busy, error, run } = useAction();
  const [done, setDone] = useState<string | null>(null);
  const code = useCheckinCredential(api, gym, child);
  const actions = classActions(api, orgId);
  const query = useQuery(`checkin:${orgId}`, async () => {
    const [rules, booked] = await Promise.all([actions.checkinRules(), actions.visits()]);
    return { rules, visits: visitsOf(booked.reservations, booked.appointments) };
  });

  const { rules, visits = [] } = query.data ?? {};
  const open = rules ? visits.filter((v) => canCheckIn(v, v, rules, now) || (v.checkedIn && now < Date.parse(v.endsAt))) : [];
  const next = rules && visits.find((v) => v.status === 'booked' && !v.checkedIn && checkinOpensAt(v, rules).getTime() > now);

  const checkIn = (v: Visit) => {
    if (rules && needsGymCode(rules)) return router.push({ pathname: '/check-in-code', params: v.target });
    void run(v.id, async () => {
      setDone(null);
      await actions.checkIn(v.target);
      setDone(`${child ? `${child.firstName} is` : 'You are'} checked in to ${v.name}.`);
      await query.reload();
    });
  };

  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void Promise.all([query.refresh(), code.refresh()])}>
      <Card>
        {code.credential ? <CheckinCode credential={code.credential} name={child?.firstName} /> : code.error ? null : <Loading label="Getting your code…" />}
        {code.credential ? (
          <Muted style={styles.centered}>
            {code.error ? 'You are offline. The code works all the same.' : 'Hold it up to the kiosk, or show it at the front desk.'}
          </Muted>
        ) : (
          <ErrorNotice error={code.error} action={code.error && code.error.code !== 'code_revoked' ? <Button label="Try again" variant="secondary" onPress={() => void code.refresh()} /> : undefined} />
        )}
      </Card>

      {rules?.appCheckin === 'off' ? null : (
        <>
          <SectionTitle>Check in on this phone</SectionTitle>
          {done && !error ? <Notice tone="success">{done}</Notice> : null}
          <ErrorNotice error={error} />
          <ErrorNotice error={query.error} />
          {query.loading ? <Muted>Loading your bookings…</Muted> : null}
          {open.map((v) => (
            <Card key={v.id}>
              <View style={styles.booking}>
                <View style={styles.what}>
                  <Text style={styles.name}>{v.name}</Text>
                  <Muted>{dayTimeIn(v.startsAt, v.timezone)}</Muted>
                </View>
                {v.checkedIn ? <Badge label="Checked in" tone="success" /> : null}
              </View>
              {v.checkedIn ? null : (
                <Button
                  label="Check in"
                  busyLabel="Checking in…"
                  accessibilityLabel={`Check in to ${v.name}`}
                  busy={busy === v.id}
                  disabled={busy !== null}
                  onPress={() => checkIn(v)}
                />
              )}
            </Card>
          ))}
          {rules && open.length === 0 ? (
            <Muted>
              {next && checkinOpensAt(next, rules).getTime() - now < DAY_MS
                ? `Check-in to ${next.name} opens at ${checkinOpensLabel(next, rules)}.`
                : `${child ? `${child.firstName} has` : 'You have'} no booking that is open for check-in now.`}
            </Muted>
          ) : null}
        </>
      )}
    </Screen>
  );
}

const useStyles = makeStyles(({ color, space, font }) => ({
  centered: { textAlign: 'center' },
  booking: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  what: { flex: 1, gap: 2 },
  name: { fontSize: font.size.md, fontWeight: '600', color: color.text },
}));
