import { memberCode, STEP_SECONDS, stepAt } from '@openjim/checkin-code';
import { qrSquares } from '@openjim/checkin-code/qr';
import { memo, useMemo } from 'react';
import { Text, View } from 'react-native';
import type { StoredCredential } from '@/lib/checkinCredential';
import { makeStyles } from '@/lib/theme';
import { useNow } from '@/lib/useNow';

const SQUARE = 8;

/**
 * Drawn with plain views, one per run of dark squares, so the app needs no graphics library. Black on white whatever the theme, for scanners.
 * Kept, because the seconds counted down beside it would otherwise draw its hundreds of views again each time.
 */
const QrCode = memo(function QrCode({ text, label }: { text: string; label: string }) {
  const styles = useStyles();
  const { size, runs } = useMemo(() => {
    const squares = qrSquares(text);
    return { size: squares.length * SQUARE, runs: darkRuns(squares) };
  }, [text]);
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} style={styles.paper}>
      <View style={{ width: size, height: size }}>
        {runs.map((r) => (
          <View key={`${r.x}:${r.y}`} style={[styles.dark, { left: r.x * SQUARE, top: r.y * SQUARE, width: r.length * SQUARE }]} />
        ))}
      </View>
    </View>
  );
});

function darkRuns(squares: boolean[][]): Array<{ x: number; y: number; length: number }> {
  const runs: Array<{ x: number; y: number; length: number }> = [];
  squares.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (!row[x]) continue;
      const start = x;
      while (row[x + 1]) x++;
      runs.push({ x: start, y, length: x - start + 1 });
    }
  });
  return runs;
}

/** The check-in code of the member, or of the child called `name`, made on this device and replaced every half minute. */
export function CheckinCode({ credential, name }: { credential: StoredCredential; name?: string | undefined }) {
  const styles = useStyles();
  const now = useNow(1000) + credential.ahead;
  const seconds = STEP_SECONDS - Math.floor(now / 1000 - stepAt(now) * STEP_SECONDS);
  const code = memberCode(credential, now);
  return (
    <View style={styles.code} testID="checkin-code">
      <QrCode text={code} label={name ? `${name}’s check-in code` : 'Your check-in code'} />
      {name ? <Text style={styles.name}>{name}’s code</Text> : null}
      <Text style={styles.next}>New code in {seconds} s</Text>
    </View>
  );
}

const useStyles = makeStyles(({ color, radius, space, font, scan }) => ({
  code: { alignItems: 'center', gap: space.sm },
  // With the two squares of margin in the code, the four that scanners want: on a dark screen nothing around it is light. It
  // reaches into the padding of the card it is on, to fit narrow phones.
  paper: { backgroundColor: scan.paper, padding: 2 * SQUARE, marginHorizontal: -space.sm, borderRadius: radius.md },
  dark: { position: 'absolute', height: SQUARE, backgroundColor: scan.ink },
  name: { fontSize: font.size.md, fontWeight: '600', color: color.text },
  next: { fontSize: font.size.sm, color: color.textMuted },
}));
