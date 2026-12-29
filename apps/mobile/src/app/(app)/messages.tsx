import { uuid } from 'expo';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { NotificationOffer } from '@/components/NotificationOffer';
import { Button, Empty, ErrorNotice, Field, Loading, Muted, Notice, tint } from '@/components/ui';
import { toApiError, unwrap, type MyMessage } from '@/lib/api';
import { dateIn, timeIn } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { theme } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { useQuery } from '@/lib/useQuery';
import { useRepeat } from '@/lib/useRepeat';

/** What the member and the staff have written to each other. */
export default function MessagesScreen() {
  const { api } = useSession();
  const { orgId, gym, child } = useGym();
  const insets = useSafeAreaInsets();
  const params = { path: { orgId } };
  const query = useQuery(`messages:${orgId}`, () => unwrap(api.GET('/v1/my/orgs/{orgId}/conversation', { params })));
  useRepeat(query.reload, 5000);
  const [earlier, setEarlier] = useState<{ messages: MyMessage[]; more: boolean }>();
  const [body, setBody] = useState('');
  const { busy, error, run } = useAction();
  // Kept until there is a clear answer, so that trying again after a lost connection does not send it twice.
  const request = useRef<{ body: string; id: string }>(undefined);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const atEnd = useRef(true);

  const { data } = query;
  const newest = data?.messages.at(-1)?.id;
  const unread = data?.unread;
  useEffect(() => {
    if (!unread || !newest) return;
    void unwrap(api.POST('/v1/my/orgs/{orgId}/conversation/read', { params: { path: { orgId } }, body: { upTo: newest } })).catch(() => undefined);
  }, [api, orgId, unread, newest, data]);
  useEffect(() => {
    atEnd.current = true;
  }, [newest]);

  if (query.loading) return <Loading label="Loading messages…" />;
  const messages = [...new Map([...(earlier?.messages ?? []), ...(data?.messages ?? [])].map((m) => [m.id, m])).values()];

  const send = () =>
    void run('send', async () => {
      if (request.current?.body !== body) request.current = { body, id: uuid.v4() };
      try {
        await unwrap(api.POST('/v1/my/orgs/{orgId}/conversation/messages', { params, body: { requestId: request.current.id, body } }));
      } catch (err) {
        const { status } = toApiError(err);
        if (status > 0 && status < 500) request.current = undefined;
        throw err;
      }
      request.current = undefined;
      setBody('');
      await query.reload();
    });
  const loadEarlier = () =>
    void run('earlier', async () => {
      const found = await unwrap(api.GET('/v1/my/orgs/{orgId}/conversation', { params: { ...params, query: { before: messages[0]!.id } } }));
      atEnd.current = false;
      setEarlier({ messages: [...found.messages, ...messages], more: found.more });
    });

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={insets.top + 44} style={styles.screen}>
      <ScrollView
        ref={scroll}
        contentContainerStyle={styles.messages}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => {
          if (atEnd.current) scroll.current?.scrollToEnd({ animated: false });
        }}
      >
        <ErrorNotice error={query.error} action={<Button label="Try again" variant="secondary" onPress={() => void query.reload()} />} />
        {child ? <Muted style={styles.about}>{`About ${child.firstName}`}</Muted> : null}
        {(earlier?.more ?? data?.more) ? <Button label="Earlier messages" variant="link" busy={busy === 'earlier'} onPress={loadEarlier} /> : null}
        {data && messages.length === 0 ? (
          data.open ? (
            <Empty title="No messages yet">{`Write to the staff of ${gym.orgName}. You get an email when they answer.`}</Empty>
          ) : (
            <Empty title="No messages here">{`${gym.orgName} does not take messages here. Call or email them instead.`}</Empty>
          )
        ) : null}
        {messages.map((m) => (
          <View key={m.id} style={m.fromGym ? styles.theirs : styles.mine}>
            <View style={[styles.bubble, m.fromGym ? styles.bubbleTheirs : styles.bubbleMine]}>
              <Text selectable style={styles.words}>
                {m.body}
              </Text>
            </View>
            <Muted>{`${m.fromGym ? gym.orgName : (m.by ?? 'You')} · ${dateIn(m.at, gym.timezone)}, ${timeIn(m.at, gym.timezone)}`}</Muted>
          </View>
        ))}
        {data?.open && messages.length > 0 ? <NotificationOffer title="Hear when they answer">Your phone can tell you as soon as the gym has answered.</NotificationOffer> : null}
      </ScrollView>
      <View style={[styles.composer, { paddingBottom: theme.space.md + insets.bottom }]}>
        <ErrorNotice error={error} />
        {data?.open ? (
          <>
            <Field label="Message" value={body} onChangeText={setBody} multiline maxLength={2000} editable={busy !== 'send'} style={styles.input} />
            <Button label="Send" busyLabel="Sending…" busy={busy === 'send'} disabled={body.trim() === ''} onPress={send} />
          </>
        ) : data && messages.length > 0 ? (
          <Notice>{`${gym.orgName} no longer takes messages here. Call or email them instead.`}</Notice>
        ) : null}
      </View>
    </KeyboardAvoidingView>
  );
}

const { color, radius, space, font } = theme;
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.background },
  messages: { padding: space.lg, gap: space.md, width: '100%', maxWidth: 640, alignSelf: 'center' },
  about: { textAlign: 'center' },
  mine: { alignItems: 'flex-end', gap: 2 },
  theirs: { alignItems: 'flex-start', gap: 2 },
  bubble: { maxWidth: '88%', borderRadius: radius.lg, paddingHorizontal: space.md, paddingVertical: space.sm },
  bubbleMine: { backgroundColor: tint(color.brand) },
  bubbleTheirs: { backgroundColor: color.surface, borderWidth: 1, borderColor: color.border },
  words: { fontSize: font.size.md, lineHeight: 21, color: color.text },
  composer: { gap: space.sm, paddingHorizontal: space.lg, paddingTop: space.md, width: '100%', maxWidth: 640, alignSelf: 'center' },
  input: { maxHeight: 140, textAlignVertical: 'top' },
});
