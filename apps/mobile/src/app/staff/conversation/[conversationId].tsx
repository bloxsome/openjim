import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MessageBubble } from '@/components/MessageBubble';
import { Segments } from '@/components/Segments';
import { Button, ErrorNotice, Field, Loading, Muted, Notice, Screen, SectionTitle } from '@/components/ui';
import { toApiError, unwrap } from '@/lib/api';
import { dateIn, timeIn } from '@/lib/format';
import { useSession } from '@/lib/session';
import { useStaff } from '@/lib/staff';
import { makeStyles } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { useQuery } from '@/lib/useQuery';
import { useRepeat } from '@/lib/useRepeat';
import { useRequestId } from '@/lib/useRequestId';

type Channel = 'app' | 'sms' | 'email';
const CHANNELS: Record<Channel, string> = { app: 'App', sms: 'Text', email: 'Email' };

/** One conversation of the gym's inbox, opened from a notification, to read and answer. The rest of the inbox is on the web. */
export default function ConversationScreen() {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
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
  const request = useRequestId();

  const { data } = query;
  const latest = data?.latestId;
  const unread = data?.unread;
  const mayAnswer = can('inbox.reply');
  useEffect(() => {
    if (!unread || !latest || !mayAnswer) return;
    void unwrap(api.POST('/v1/orgs/{orgId}/conversations/{conversationId}/read', { params: { path: { orgId, conversationId } }, body: { upTo: latest } })).catch(() => {});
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
    // Whoever empties the field is done with that answer, whatever became of it.
    if (text.trim() === '') {
      request.startOver();
      setSeen(undefined);
    } else if (seen === undefined) setSeen(data.latestId);
    setBody(text);
  };
  const send = (quietHours?: 'send' | 'wait') =>
    void run(quietHours ?? 'answer', async () => {
      if (!way) return;
      try {
        await unwrap(
          api.POST('/v1/orgs/{orgId}/conversations/{conversationId}/replies', {
            params: { path },
            body: { requestId: request.idFor(), channel: way.channel, body, seen: seen === undefined ? data.latestId : seen, ...(quietHours ? { quietHours } : {}) },
          }),
        );
      } catch (err) {
        const { code } = toApiError(err);
        request.failed(err);
        setQuiet(code === 'quiet_hours');
        if (code === 'answered_meanwhile' || code === 'already_sent') {
          // What was sent meanwhile is shown now, so sending again is a decision made knowing it.
          setSeen(undefined);
          await query.reload();
        }
        throw err;
      }
      write('');
      setQuiet(false);
      await query.reload();
    });

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={insets.top + 44} style={styles.flex}>
      <Screen>
        <SectionTitle>{data.person?.name ?? data.phone ?? 'Conversation'}</SectionTitle>
        {data.assignedTo ? <Muted>{`Assigned to ${data.assignedTo.name}`}</Muted> : null}
        <ErrorNotice error={query.error} />
        {data.sharedNumbers.map((n) => (
          <Notice key={n.phone}>{`${n.people.map((p) => p.name).join(', ')} has the number ${n.phone} too, so check who wrote.`}</Notice>
        ))}
        {data.thread.more ? <Muted>Older messages are in the inbox on the web.</Muted> : null}
        {written.map((m) => (
          <MessageBubble
            key={m.id}
            ours={m.fromGym}
            subject={m.channel === 'email' ? m.subject : null}
            body={m.body}
            about={[m.by ?? (m.fromGym ? gym.org.name : null), CHANNELS[m.channel], `${dateIn(m.at, zone)}, ${timeIn(m.at, zone)}`].filter(Boolean).join(' · ')}
          >
            {m.otherAddress ? <Muted>{`Sent from ${m.address}, which is not on their profile.`}</Muted> : null}
            {m.attachments > 0 ? <Muted>{m.attachments === 1 ? 'A file came with it and was not kept.' : `${m.attachments} files came with it and were not kept.`}</Muted> : null}
            {m.note ? <Muted>{m.note}</Muted> : null}
            {m.delivery && ['failed', 'bounced', 'skipped'].includes(m.delivery.status) ? <Text style={styles.failed}>{`Not delivered${m.delivery.detail ? `: ${m.delivery.detail}` : ''}`}</Text> : null}
          </MessageBubble>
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
            <Muted>{`${way.channel === 'app' ? 'In the app' : CHANNELS[way.channel]} to ${[way.to, way.address].filter(Boolean).join(', ')}`}</Muted>
            <Field label="Answer" value={body} onChangeText={write} multiline maxLength={5000} editable={busy === null} style={styles.input} />
            <ErrorNotice
              error={error}
              action={
                error?.code === 'already_sent' ? (
                  <Button
                    label="Send as another answer"
                    variant="secondary"
                    onPress={() => {
                      request.startOver();
                      send();
                    }}
                  />
                ) : undefined
              }
            />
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
    </KeyboardAvoidingView>
  );
}

const useStyles = makeStyles(({ color, space, type }) => ({
  flex: { flex: 1 },
  failed: { ...type.small, color: color.danger },
  composer: { gap: space.sm },
  input: { maxHeight: 140, textAlignVertical: 'top' },
}));
