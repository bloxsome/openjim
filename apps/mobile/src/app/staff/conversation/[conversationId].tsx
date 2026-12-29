import { uuid } from 'expo';
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Segments } from '@/components/Segments';
import { Button, ErrorNotice, Field, Loading, Muted, Notice, Screen, SectionTitle, tint } from '@/components/ui';
import { toApiError, unwrap } from '@/lib/api';
import { dateIn, timeIn } from '@/lib/format';
import { useSession } from '@/lib/session';
import { useStaff } from '@/lib/staff';
import { theme } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { useQuery } from '@/lib/useQuery';
import { useRepeat } from '@/lib/useRepeat';

type Channel = 'app' | 'sms' | 'email';
const CHANNELS: Record<Channel, string> = { app: 'App', sms: 'Text', email: 'Email' };

/** One conversation of the gym's inbox, opened from a notification, to read and answer. The rest of the inbox is on the web. */
export default function ConversationScreen() {
  const { conversationId } = useLocalSearchParams<{ conversationId: string }>();
  const { api } = useSession();
  const { orgId, gym, can, location } = useStaff();
  const path = { orgId, conversationId };
  const query = useQuery(`conversation:${conversationId}`, () => unwrap(api.GET('/v1/orgs/{orgId}/conversations/{conversationId}', { params: { path } })));
  useRepeat(query.reload, 10_000);
  const [body, setBody] = useState('');
  const [chosen, setChosen] = useState<Channel>();
  const [quiet, setQuiet] = useState(false);
  // The latest message when this answer was begun, so that the server can tell whether a colleague has answered since.
  const [seen, setSeen] = useState<string | null>();
  const { busy, error, run, clearError } = useAction();
  // Kept until there is a clear answer, so that trying again after a lost connection does not send it twice.
  const request = useRef<{ about: string; id: string }>(undefined);

  const { data } = query;
  const latest = data?.latestId;
  const unread = data?.unread;
  const mayAnswer = can('inbox.reply');
  useEffect(() => {
    if (!unread || !latest || !mayAnswer) return;
    void unwrap(api.POST('/v1/orgs/{orgId}/conversations/{conversationId}/read', { params: { path: { orgId, conversationId } }, body: { upTo: latest } })).catch(() => undefined);
  }, [api, orgId, conversationId, unread, latest, mayAnswer]);

  if (query.loading) return <Loading label="Loading messages…" />;
  if (!data) {
    return (
      <Screen>
        <ErrorNotice error={query.error} action={<Button label="Try again" variant="secondary" onPress={() => void query.reload()} />} />
      </Screen>
    );
  }

  const written = data.thread.items.filter((i) => i.kind === 'message');
  const usable = data.channels.filter((c) => c.reason === null);
  // The way they wrote last, unless it cannot be used.
  const theirs = written.findLast((i) => !i.fromGym)?.channel;
  const way = usable.find((c) => c.channel === chosen) ?? usable.find((c) => c.channel === theirs) ?? usable[0];
  const zone = location?.timezone ?? 'UTC';

  const write = (text: string) => {
    if (seen === undefined) setSeen(data.latestId);
    setBody(text);
  };
  const send = (quietHours?: 'send' | 'wait') =>
    void run(quietHours ?? 'answer', async () => {
      if (!way) return;
      const about = JSON.stringify([way.channel, body, quietHours]);
      if (request.current?.about !== about) request.current = { about, id: uuid.v4() };
      try {
        await unwrap(
          api.POST('/v1/orgs/{orgId}/conversations/{conversationId}/replies', {
            params: { path },
            body: { requestId: request.current.id, channel: way.channel, body, seen: seen === undefined ? data.latestId : seen, ...(quietHours ? { quietHours } : {}) },
          }),
        );
      } catch (err) {
        const { status, code } = toApiError(err);
        if (status > 0 && status < 500) request.current = undefined;
        setQuiet(code === 'quiet_hours');
        if (code === 'answered_meanwhile') {
          // What the colleague wrote is shown now, so sending again is a decision made knowing it.
          setSeen(undefined);
          await query.reload();
        }
        throw err;
      }
      request.current = undefined;
      setBody('');
      setSeen(undefined);
      setQuiet(false);
      await query.reload();
    });

  return (
    <Screen>
      <SectionTitle>{data.person?.name ?? data.phone ?? 'Conversation'}</SectionTitle>
      {data.assignedTo ? <Muted>{`Assigned to ${data.assignedTo.name}`}</Muted> : null}
      <ErrorNotice error={query.error} />
      {data.sharedNumbers.map((n) => (
        <Notice key={n.phone}>{`${n.people.map((p) => p.name).join(', ')} has the number ${n.phone} too, so check who wrote.`}</Notice>
      ))}
      {data.thread.more ? <Muted>Older messages are in the inbox on the web.</Muted> : null}
      {written.map((m) => (
        <View key={m.id} style={m.fromGym ? styles.ours : styles.theirs}>
          <View style={[styles.bubble, m.fromGym ? styles.bubbleOurs : styles.bubbleTheirs]}>
            {m.channel === 'email' && m.subject ? <Text style={styles.subject}>{m.subject}</Text> : null}
            <Text selectable style={styles.words}>
              {m.body}
            </Text>
          </View>
          <Muted>{[m.by ?? (m.fromGym ? gym.org.name : null), CHANNELS[m.channel], `${dateIn(m.at, zone)}, ${timeIn(m.at, zone)}`].filter(Boolean).join(' · ')}</Muted>
          {m.otherAddress ? <Muted>{`Sent from ${m.address}, which is not on their profile.`}</Muted> : null}
          {m.attachments > 0 ? <Muted>{m.attachments === 1 ? 'A file came with it and was not kept.' : `${m.attachments} files came with it and were not kept.`}</Muted> : null}
          {m.note ? <Muted>{m.note}</Muted> : null}
          {m.delivery && ['failed', 'bounced', 'skipped'].includes(m.delivery.status) ? <Text style={styles.failed}>{`Not delivered${m.delivery.detail ? `: ${m.delivery.detail}` : ''}`}</Text> : null}
        </View>
      ))}
      {!mayAnswer ? null : way ? (
        <View style={styles.composer}>
          {usable.length > 1 ? (
            <Segments
              label="Answer by"
              value={way.channel}
              options={usable.map((c) => ({ id: c.channel, name: CHANNELS[c.channel] }))}
              onChange={(channel) => {
                setChosen(channel);
                setQuiet(false);
                clearError();
              }}
            />
          ) : null}
          <Muted>{`${CHANNELS[way.channel]} to ${[way.to, way.address].filter(Boolean).join(', ')}`}</Muted>
          <Field label="Answer" value={body} onChangeText={write} multiline maxLength={5000} editable={busy === null} style={styles.input} />
          <ErrorNotice error={error} />
          {quiet ? (
            <>
              <Button label="Send now" busy={busy === 'send'} disabled={busy !== null} onPress={() => send('send')} />
              <Button label="Send when quiet hours end" variant="secondary" busy={busy === 'wait'} disabled={busy !== null} onPress={() => send('wait')} />
            </>
          ) : (
            <Button label="Send" busyLabel="Sending…" busy={busy === 'answer'} disabled={busy !== null || body.trim() === ''} onPress={() => send()} />
          )}
        </View>
      ) : (
        <Notice>{`There is no way to answer: ${data.channels.map((c) => c.reason).join('. ')}`}</Notice>
      )}
    </Screen>
  );
}

const { color, radius, space, font } = theme;
const styles = StyleSheet.create({
  ours: { alignItems: 'flex-end', gap: 2 },
  theirs: { alignItems: 'flex-start', gap: 2 },
  bubble: { maxWidth: '88%', borderRadius: radius.lg, paddingHorizontal: space.md, paddingVertical: space.sm },
  bubbleOurs: { backgroundColor: tint(color.brand) },
  bubbleTheirs: { backgroundColor: color.surface, borderWidth: 1, borderColor: color.border },
  subject: { fontSize: font.size.sm, fontWeight: '600', color: color.text },
  words: { fontSize: font.size.md, lineHeight: 21, color: color.text },
  failed: { fontSize: font.size.sm, color: color.danger },
  composer: { gap: space.sm },
  input: { maxHeight: 140, textAlignVertical: 'top' },
});
