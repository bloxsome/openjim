import { useRouter } from 'expo-router';
import { useState } from 'react';
import { ClassCard } from '@/components/staff/ClassCard';
import { Segments } from '@/components/Segments';
import { Button, Empty, ErrorNotice, Loading, Notice, Screen, SectionTitle } from '@/components/ui';
import { unwrap, type CoachClass, type StaffClass } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useStaff } from '@/lib/staff';
import { aroundToday, classScopes, todaysClasses } from '@/lib/staffClasses';
import { useCover } from '@/lib/useCover';
import { useNow } from '@/lib/useNow';
import { useQuery } from '@/lib/useQuery';

const SCOPE_NAMES = { mine: 'My classes', all: 'All classes' };

export default function TodayScreen() {
  const { api } = useSession();
  const { orgId, gym, locations, refreshGym } = useStaff();
  const router = useRouter();
  const now = useNow();
  const scopes = classScopes(gym);
  const [chosen, setChosen] = useState(scopes[0]!);
  const scope = scopes.includes(chosen) ? chosen : scopes[0]!;
  const cover = useCover();
  const query = useQuery<Array<StaffClass | CoachClass>>(`staff-today:${orgId}:${scope}`, () => {
    const params = { path: { orgId }, query: aroundToday(Date.now()) };
    return scope === 'mine' ? unwrap(api.GET('/v1/orgs/{orgId}/coaching/classes', { params })) : unwrap(api.GET('/v1/orgs/{orgId}/class-sessions', { params }));
  });
  const { ahead, over } = todaysClasses(query.data ?? [], now);
  const asked = cover.data ?? [];

  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void Promise.all([query.refresh(), cover.reload(), refreshGym()])}>
      {asked.length > 0 ? (
        <Notice tone="brand" action={<Button label="Have a look" variant="secondary" onPress={() => router.navigate('/staff/classes')} />}>
          {asked.length === 1 ? `${asked[0]!.coach.name} is looking for cover for ${asked[0]!.session.name}.` : `Colleagues are looking for cover for ${asked.length} classes.`}
        </Notice>
      ) : null}
      {scopes.length > 1 ? <Segments label="Whose classes" options={scopes.map((id) => ({ id, name: SCOPE_NAMES[id] }))} value={scope} onChange={setChosen} /> : null}
      <ErrorNotice error={query.error} />
      {query.loading ? <Loading label="Loading today’s classes…" /> : null}
      {query.data && ahead.length === 0 ? (
        <Empty title={over.length > 0 ? 'No more classes today' : scope === 'mine' ? 'You have no classes today' : 'No classes today'}>
          {locations.length === 0
            ? 'Classes happen at a location. Add one in the web console under Settings.'
            : over.length > 0
              ? 'The ones that are over are listed below.'
              : scope === 'mine' && scopes.length > 1
                ? 'All classes shows what everyone else is teaching.'
                : 'Classes are planned in the web console under Schedule.'}
        </Empty>
      ) : null}
      {ahead.map((s) => (
        <ClassCard key={s.id} session={s} />
      ))}
      {over.length > 0 ? <SectionTitle>Earlier today</SectionTitle> : null}
      {over.map((s) => (
        <ClassCard key={s.id} session={s} />
      ))}
    </Screen>
  );
}
