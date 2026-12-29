import { axisTicks, datePositions, formatTick, type Chart } from '@openjim/training';
import { useState } from 'react';
import { StyleSheet, Text, View, type GestureResponderEvent } from 'react-native';
import { calendarDate } from '@/lib/format';
import { makeStyles } from '@/lib/theme';

const HEIGHT = 200;
const PAD = 8;
const DOT = 9;

/**
 * One line of results over time, drawn with plain views so the app needs no
 * drawing library. Touch it to read a point; the screens that show it also list every value.
 */
export function ProgressChart({ chart, title }: { chart: Chart; title: string }) {
  const styles = useStyles();
  const [width, setWidth] = useState(0);
  const [touched, setTouched] = useState<number>();
  const { points } = chart;
  const last = points.length - 1;
  const ticks = axisTicks(points.map((p) => p.value), chart.kind);
  const labels = ticks.map((t) => formatTick(chart, t));
  const left = Math.max(...labels.map((l) => l.length)) * 7.5 + 10;
  const across = datePositions(points.map((p) => p.on));
  const x = (i: number) => left + DOT + across[i]! * (width - left - 2 * DOT);
  const y = (value: number) => PAD + (1 - (value - ticks[0]!) / (ticks.at(-1)! - ticks[0]!)) * (HEIGHT - 2 * PAD);
  const active = touched === undefined ? last : Math.min(touched, last);
  const shown = points[active]!;
  const touch = (event: GestureResponderEvent) => {
    const at = event.nativeEvent.locationX;
    setTouched(points.reduce((best, _, i) => (Math.abs(x(i) - at) < Math.abs(x(best) - at) ? i : best), 0));
  };

  return (
    <View style={styles.box}>
      <Text style={styles.title}>
        {title} <Text style={styles.muted}>({chart.unit})</Text>
      </Text>
      <Text style={styles.muted}>
        <Text style={styles.value}>{shown.label}</Text> {calendarDate(shown.on)}
      </Text>
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={`${title}: ${points.map((p) => `${calendarDate(p.on)}, ${p.label}`).join('; ')}`}
        style={styles.plot}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        onStartShouldSetResponder={() => true}
        onResponderGrant={touch}
        onResponderMove={touch}
      >
        {width > 0 ? (
          // The touched position is relative to the view under the finger, so nothing inside may take the touch.
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            {ticks.map((t, i) => (
              <View key={t}>
                <View style={[styles.grid, { left, top: y(t) }]} />
                <Text style={[styles.tick, { width: left - 6, top: y(t) - 8 }]}>{labels[i]}</Text>
              </View>
            ))}
            <View style={[styles.cursor, { left: x(active) }]} />
            {points.slice(1).map((p, i) => {
              const [x1, y1, x2, y2] = [x(i), y(points[i]!.value), x(i + 1), y(p.value)];
              const length = Math.hypot(x2 - x1, y2 - y1);
              return (
                <View
                  key={i}
                  style={[
                    styles.line,
                    { width: length, left: (x1 + x2 - length) / 2, top: (y1 + y2) / 2 - 1, transform: [{ rotate: `${Math.atan2(y2 - y1, x2 - x1)}rad` }] },
                  ]}
                />
              );
            })}
            {points.map((p, i) => {
              const size = i === active ? DOT + 7 : DOT + 4;
              return <View key={i} style={[styles.dot, { width: size, height: size, borderRadius: size / 2, left: x(i) - size / 2, top: y(p.value) - size / 2 }]} />;
            })}
          </View>
        ) : null}
      </View>
      <View style={[styles.dates, { marginLeft: left }]}>
        <Text style={styles.muted}>{calendarDate(points[0]!.on)}</Text>
        {last > 0 ? <Text style={styles.muted}>{calendarDate(points[last]!.on)}</Text> : null}
      </View>
    </View>
  );
}

const useStyles = makeStyles(({ color, space, font }) => ({
  box: { gap: space.xs },
  title: { fontSize: font.size.md, fontWeight: '600', color: color.text },
  muted: { fontSize: font.size.sm, fontWeight: '400', color: color.textMuted },
  value: { fontSize: font.size.md, fontWeight: '700', color: color.text },
  plot: { height: HEIGHT, marginTop: space.sm },
  grid: { position: 'absolute', right: 0, height: 1, backgroundColor: color.border },
  tick: { position: 'absolute', left: 0, textAlign: 'right', fontSize: 12, lineHeight: 16, color: color.textMuted, fontVariant: ['tabular-nums'] },
  cursor: { position: 'absolute', top: PAD, bottom: PAD, width: 1, backgroundColor: color.textMuted, opacity: 0.4 },
  line: { position: 'absolute', height: 2, borderRadius: 1, backgroundColor: color.brandInk },
  dot: { position: 'absolute', backgroundColor: color.brandInk, borderWidth: 2, borderColor: color.surface },
  dates: { flexDirection: 'row', justifyContent: 'space-between' },
}));
