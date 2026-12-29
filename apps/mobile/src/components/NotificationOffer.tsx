import { Text } from 'react-native';
import { useNotifications } from '@/lib/notifications';
import { theme } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { Button, Card, ErrorNotice, Muted } from './ui';

/**
 * Asks once whether someone wants notifications, where they have a use for them, before the phone asks: most phones let an
 * app ask only once.
 */
export function NotificationOffer({ title, children }: { title: string; children: string }) {
  const { offered, turnOn, later } = useNotifications();
  const { busy, error, run } = useAction();
  if (!offered) return null;
  return (
    <Card tone="brand">
      <Text accessibilityRole="header" style={{ fontSize: theme.font.size.lg, fontWeight: '700', color: theme.color.text }}>
        {title}
      </Text>
      <Muted>{children}</Muted>
      <ErrorNotice error={error} />
      <Button label="Turn on notifications" busy={busy === 'on'} disabled={busy !== null} onPress={() => void run('on', turnOn)} />
      <Button label="Not now" variant="link" disabled={busy !== null} onPress={() => void run('later', later)} />
    </Card>
  );
}
