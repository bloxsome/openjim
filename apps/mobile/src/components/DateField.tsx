import { useState } from 'react';
import { View } from 'react-native';
import { Button, Field, Muted } from './ui';
import { calendarLong, shiftDay } from '@/lib/format';
import { makeStyles } from '@/lib/theme';

/** A day, typed as YYYY-MM-DD or reached with the arrows: a date picker would need another library. */
export function DateField({ label, value, today, min, max, onChange }: { label: string; value: string; today: string; min?: string; max?: string; onChange: (day: string) => void }) {
  const styles = useStyles();
  const [typed, setTyped] = useState(value);
  const set = (day: string) => {
    setTyped(day);
    onChange(day);
  };
  // Rejects days that do not exist, such as 30 February, which Date would turn into another one.
  const valid = (day: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day)) && shiftDay(day, 0) === day && (!min || day >= min) && (!max || day <= max);
  const named = (what: string) => (label === 'Date' ? what : `${what}, ${label.toLowerCase()}`);
  return (
    <View style={styles.date}>
      <View style={styles.line}>
        <Button label="←" accessibilityLabel={named('Day before')} variant="secondary" disabled={!!min && value <= min} onPress={() => set(shiftDay(value, -1))} />
        <View style={styles.grow}>
          <Field
            label={label}
            keyboardType="numbers-and-punctuation"
            maxLength={10}
            value={typed}
            onChangeText={(text) => {
              setTyped(text);
              if (valid(text)) onChange(text);
            }}
            onBlur={() => setTyped(value)}
          />
        </View>
        <Button label="→" accessibilityLabel={named('Day after')} variant="secondary" disabled={!!max && value >= max} onPress={() => set(shiftDay(value, 1))} />
      </View>
      <Muted>{value === today ? 'Today' : calendarLong(value)}</Muted>
    </View>
  );
}

const useStyles = makeStyles(({ space }) => ({
  line: { flexDirection: 'row', alignItems: 'flex-end', gap: space.sm },
  date: { gap: space.xs },
  grow: { flex: 1 },
}));
