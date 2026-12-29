import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import type { ClassSession } from '@/lib/api';
import { calendarLong, dayIn, timeRangeIn } from '@/lib/format';
import { makeStyles } from '@/lib/theme';

interface Props {
  session: Pick<ClassSession, 'name' | 'startsAt' | 'endsAt' | 'timezone'>;
  /** A line under the time, such as who coaches. */
  detail?: string | undefined;
  /** A badge for the state of the class. */
  children?: ReactNode;
}

/** The top of a class's own screen, for members and staff: its name, day and time. */
export function ClassHeader({ session, detail, children }: Props) {
  const styles = useStyles();
  return (
    <View style={styles.header}>
      <Text accessibilityRole="header" style={styles.title}>
        {session.name}
      </Text>
      <Text style={styles.when}>{calendarLong(dayIn(session.startsAt, session.timezone))}</Text>
      <Text style={styles.when}>{timeRangeIn(session, session.timezone)}</Text>
      {detail === undefined ? null : <Text style={styles.when}>{detail}</Text>}
      {children}
    </View>
  );
}

const useStyles = makeStyles(({ color, space, type, font }) => ({
  header: { gap: space.xs },
  title: { ...type.title, color: color.text },
  when: { fontSize: font.size.md, color: color.textMuted },
}));
