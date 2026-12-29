import { useState } from 'react';
import { Text, View } from 'react-native';
import { ClassCard } from '@/components/staff/ClassCard';
import { NotificationOffer } from '@/components/NotificationOffer';
import { Badge, Button, Card, Empty, ErrorNotice, Loading, Muted, Notice, Screen, SectionTitle } from '@/components/ui';
import { toApiError, unwrap, type CoverRequest } from '@/lib/api';
import { calendarLong, dayIn, whenIn } from '@/lib/format';
import { useSession } from '@/lib/session';
import { useStaff } from '@/lib/staff';
import { byDay } from '@/lib/staffClasses';
import { makeStyles } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { useCover } from '@/lib/useCover';
import { useQuery } from '@/lib/useQuery';

const HOUR = 3_600_000;
const DAYS = 14;

/** A coach's own classes in the next two weeks, and the ones colleagues ask them to take. */
export default function MyClassesScreen() {
  const styles = useStyles();
  const { api } = useSession();
  const { orgId } = useStaff();
  const cover = useCover();
  const query = useQuery(`staff-classes:${orgId}`, () => {
    // From a few hours back, so that a class under way can still be opened.
    const from = Date.now() - 4 * HOUR;
    const range = { from: new Date(from).toISOString(), to: new Date(from + DAYS * 24 * HOUR).toISOString() };
    return unwrap(api.GET('/v1/orgs/{orgId}/coaching/classes', { params: { path: { orgId }, query: range } }));
  });
  const days = byDay(query.data ?? []);

  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void Promise.all([query.refresh(), cover.reload()])}>
      <NotificationOffer title="Hear about your classes">Your phone can tell you when a colleague needs cover, or when someone changes a class you coach.</NotificationOffer>
      <ErrorNotice error={cover.error} />
      <CoverAsked asked={cover.data ?? []} onAnswered={() => Promise.all([cover.reload(), query.reload()])} />
      {cover.error ? null : <ErrorNotice error={query.error} />}
      {query.loading ? <Loading label="Loading your classes…" /> : null}
      {query.data?.length === 0 ? <Empty title="No classes in the next two weeks">Classes you lead or assist in appear here.</Empty> : null}
      {days.map(({ day, classes }) => (
        <View key={day} style={styles.day}>
          <SectionTitle>{`${day === dayIn(Date.now(), classes[0]!.timezone) ? 'Today, ' : ''}${calendarLong(day)}`}</SectionTitle>
          {classes.map((s) => (
            <ClassCard key={s.id} session={s} />
          ))}
        </View>
      ))}
    </Screen>
  );
}

const when = ({ session: s }: CoverRequest) => `${whenIn(s, s.timezone)}, ${s.location}`;

function CoverAsked({ asked, onAnswered }: { asked: CoverRequest[]; onAnswered: () => Promise<unknown> }) {
  const styles = useStyles();
  const { api } = useSession();
  const { orgId } = useStaff();
  const { busy, error, run } = useAction();
  const [failedId, setFailedId] = useState<string>();
  const [news, setNews] = useState<{ tone: 'success' | 'neutral'; text: string } | null>(null);

  const answer = (c: CoverRequest, what: 'accept' | 'decline') => {
    setFailedId(c.id);
    void run(`${what}:${c.id}`, async () => {
      setNews(null);
      const params = { params: { path: { orgId, coverId: c.id } } };
      try {
        if (what === 'decline') await unwrap(api.POST('/v1/orgs/{orgId}/cover-requests/{coverId}/decline', params));
        else {
          await unwrap(api.POST('/v1/orgs/{orgId}/cover-requests/{coverId}/accept', params));
          setNews({ tone: 'success', text: `${c.session.name} is yours: ${when(c)}. ${c.coach.name} has been told.` });
        }
      } catch (err) {
        // Too late is an answer, not something to try again: say so and take the class off the list.
        if (toApiError(err).code !== 'cover_taken') throw err;
        setNews({ tone: 'neutral', text: `Someone else has already taken ${c.session.name}, ${when(c)}.` });
      }
      await onAnswered();
    });
  };

  return (
    <>
      {news ? <Notice tone={news.tone}>{news.text}</Notice> : null}
      {asked.length > 0 ? <SectionTitle>Can you cover?</SectionTitle> : null}
      {asked.map((c) => (
        <Card key={c.id} tone="brand">
          <Text style={styles.name}>{c.session.name}</Text>
          <Text style={styles.text}>{when(c)}</Text>
          {c.role === 'assistant' ? <Badge label="Assisting" /> : null}
          <Muted>
            For {c.coach.name}
            {c.note ? `: ${c.note}` : ''}
          </Muted>
          {failedId === c.id ? <ErrorNotice error={error} /> : null}
          <View style={styles.answers}>
            <Button
              label="Take this class"
              accessibilityLabel={`Take this class, ${c.session.name}`}
              busyLabel="Accepting…"
              busy={busy === `accept:${c.id}`}
              disabled={busy !== null}
              style={styles.answer}
              onPress={() => answer(c, 'accept')}
            />
            <Button
              label="I cannot"
              accessibilityLabel={`I cannot take ${c.session.name}`}
              variant="secondary"
              busy={busy === `decline:${c.id}`}
              disabled={busy !== null}
              style={styles.answer}
              onPress={() => answer(c, 'decline')}
            />
          </View>
        </Card>
      ))}
    </>
  );
}

const useStyles = makeStyles(({ color, space, font }) => ({
  day: { gap: space.md },
  name: { fontSize: font.size.md, fontWeight: '600', color: color.text },
  text: { fontSize: font.size.md, color: color.text },
  answers: { flexDirection: 'row', gap: space.sm, marginTop: space.xs },
  answer: { flex: 1 },
}));
