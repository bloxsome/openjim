import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { BookPerson } from '@/components/staff/BookPerson';
import { CheckIn, type CheckinResult } from '@/components/staff/CheckIn';
import { Segments } from '@/components/Segments';
import { Badge, Card, Empty, ErrorNotice, Loading, Muted, Notice, Row, Screen, SectionTitle } from '@/components/ui';
import { unwrap, type Location } from '@/lib/api';
import { fullName, statusLabel, timeIn, zoneNote } from '@/lib/format';
import { checkinNews } from '@/lib/refusals';
import { useSession } from '@/lib/session';
import { useStaff } from '@/lib/staff';
import { makeStyles } from '@/lib/theme';
import { useQuery } from '@/lib/useQuery';

/** Someone found by code, card or name: who they are, and what they can check in to now. */
export default function PersonScreen() {
  const styles = useStyles();
  const { personId, ...given } = useLocalSearchParams<{ personId: string; firstName?: string; lastName?: string }>();
  const { api } = useSession();
  const { orgId, can, location, locations, selectLocation } = useStaff();
  const query = useQuery(`person:${orgId}:${personId}`, async () =>
    can('people.read') ? unwrap(api.GET('/v1/orgs/{orgId}/people/{personId}', { params: { path: { orgId, personId } } })) : null,
  );
  const profile = query.data;
  // Without the right to see profiles, the name that came with the code is all there is.
  const person = profile ?? { firstName: given.firstName ?? 'This person', lastName: given.lastName ?? '' };
  if (query.loading && !given.firstName) return <Loading />;

  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
      <Text accessibilityRole="header" style={styles.name}>
        {fullName(person)}
      </Text>
      <ErrorNotice error={query.error} />
      {profile ? (
        <Card>
          <Row label="Status" value={statusLabel(profile.status)} />
          <Row label="Email" value={profile.email ?? 'Not set'} />
          <Row label="Phone" value={profile.phone || 'Not set'} />
        </Card>
      ) : null}
      {can('attendance.manage') && location ? (
        <>
          <SectionTitle>{`Check in at ${location.name}`}</SectionTitle>
          {locations.length > 1 ? <Segments label="Location" options={locations} value={location.id} onChange={selectLocation} /> : null}
          <Options key={location.id} personId={personId} firstName={person.firstName} location={location} />
        </>
      ) : null}
      {can('attendance.manage') && !location ? <Empty title="No location yet">People check in at a location. Add one in the web console under Settings.</Empty> : null}
    </Screen>
  );
}

function Options({ personId, firstName, location }: { personId: string; firstName: string; location: Location }) {
  const styles = useStyles();
  const { api } = useSession();
  const { orgId } = useStaff();
  const [news, setNews] = useState<{ tone: 'success' | 'neutral'; text: string } | null>(null);
  const query = useQuery(`checkin-options:${orgId}:${personId}:${location.id}`, () =>
    unwrap(api.GET('/v1/orgs/{orgId}/people/{personId}/checkin-options', { params: { path: { orgId, personId }, query: { locationId: location.id } } })),
  );
  const checkedIn = (what: string) => (result: CheckinResult) => {
    setNews({ tone: result.checkin.problems.length > 0 ? 'neutral' : 'success', text: checkinNews(firstName, what, result) });
    void query.reload();
  };
  return (
    <>
      {news ? <Notice tone={news.tone}>{news.text}</Notice> : null}
      <ErrorNotice error={query.error} />
      {query.loading ? <Muted>Loading classes…</Muted> : null}
      {query.data?.map((o) => (
        <Card key={o.sessionId ?? o.appointmentId}>
          <CheckIn target={o.sessionId ? { personId, sessionId: o.sessionId } : { personId, appointmentId: o.appointmentId! }} name={firstName} what={o.name} done={o.checkedIn} onDone={checkedIn(o.name)}>
            <Text style={styles.what}>{o.name}</Text>
            <Muted>
              {timeIn(o.startsAt, location.timezone)}
              {zoneNote(o.startsAt, location.timezone)}
            </Muted>
            <View>{o.booked ? <Badge label="Booked" tone="brand" /> : <Badge label="Not booked" />}</View>
          </CheckIn>
          {o.booked || o.checkedIn || !o.sessionId ? null : (
            <BookPerson
              sessionId={o.sessionId}
              person={{ id: personId, firstName }}
              full={false}
              onBooked={(text) => {
                setNews({ tone: 'success', text });
                void query.reload();
              }}
            />
          )}
        </Card>
      ))}
      {query.data?.length === 0 ? <Muted>No class at {location.name} is open for check-in now.</Muted> : null}
      {query.data ? (
        <Card>
          <CheckIn target={{ personId, locationId: location.id }} name={firstName} what="open gym" done={false} onDone={checkedIn('open gym')}>
            <Text style={styles.what}>Open gym</Text>
            <Muted>A visit that is not for a class</Muted>
          </CheckIn>
        </Card>
      ) : null}
    </>
  );
}

const useStyles = makeStyles(({ color, type, font }) => ({
  name: { ...type.title, color: color.text },
  what: { fontSize: font.size.md, fontWeight: '600', color: color.text },
}));
