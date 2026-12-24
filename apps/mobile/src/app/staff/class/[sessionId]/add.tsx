import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { BookPerson } from '@/components/staff/BookPerson';
import { ClassGone } from '@/components/staff/ClassGone';
import { PersonSearch } from '@/components/staff/PersonSearch';
import { Badge, ErrorNotice, Loading, Muted, Notice, Screen, SectionTitle } from '@/components/ui';
import { spotsLeft, timeRangeIn } from '@/lib/format';
import { useStaffClass } from '@/lib/useStaffClass';

/** Finds people and books them into one class. */
export default function AddToClassScreen() {
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>();
  const [news, setNews] = useState<string | null>(null);
  const query = useStaffClass(sessionId);
  if (query.loading) return <Loading />;
  if (!query.data) return <ClassGone query={query} />;
  const { session: s, roster } = query.data;
  const left = spotsLeft(s);
  const places = new Map(roster?.map((r) => [r.personId, r]));
  return (
    <Screen>
      <SectionTitle>{s.name}</SectionTitle>
      <Muted>
        {timeRangeIn(s, s.timezone)}
        {' · '}
        {left === 0 ? 'Full' : left === 1 ? '1 spot left' : `${left} spots left`}
      </Muted>
      <ErrorNotice error={query.error} />
      {news ? <Notice tone="success">{news}</Notice> : null}
      <PersonSearch
        action={(person) => {
          const place = places.get(person.id);
          if (place) return <Badge label={place.status === 'booked' ? 'On the roster' : 'On the waitlist'} />;
          return (
            <BookPerson
              sessionId={sessionId}
              person={person}
              full={left === 0}
              onBooked={(text) => {
                setNews(text);
                void query.reload();
              }}
              onRefused={() => void query.reload()}
            />
          );
        }}
      />
    </Screen>
  );
}
