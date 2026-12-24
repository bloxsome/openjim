import { StyleSheet, View, type ColorValue } from 'react-native';

export type TabIconName = 'schedule' | 'workouts' | 'bookings' | 'check-in' | 'membership' | 'profile';

/** Tab bar icons drawn with plain views, so the app needs no icon font and they take the brand color. */
export function TabIcon({ name, color, size = 24 }: { name: TabIconName; color: ColorValue; size?: number }) {
  const u = size / 24;
  const line = { backgroundColor: color, borderRadius: u };
  const box = { width: size, height: size };
  switch (name) {
    case 'schedule':
      return (
        <View style={[box, styles.center]}>
          <View style={{ width: 20 * u, height: 19 * u, borderWidth: 2 * u, borderColor: color, borderRadius: 4 * u, marginTop: 2 * u }}>
            <View style={[line, { height: 2 * u, marginTop: 3 * u, borderRadius: 0 }]} />
            <View style={[styles.dots, { marginTop: 3 * u, gap: 3 * u }]}>
              <View style={[line, { width: 3 * u, height: 3 * u }]} />
              <View style={[line, { width: 3 * u, height: 3 * u }]} />
            </View>
          </View>
        </View>
      );
    case 'workouts':
      return (
        <View style={[box, styles.dots, { gap: u }]}>
          <View style={[line, { width: 3 * u, height: 9 * u }]} />
          <View style={[line, { width: 3 * u, height: 15 * u }]} />
          <View style={[line, { width: 8 * u, height: 3 * u }]} />
          <View style={[line, { width: 3 * u, height: 15 * u }]} />
          <View style={[line, { width: 3 * u, height: 9 * u }]} />
        </View>
      );
    case 'bookings':
      return (
        <View style={[box, styles.center, { gap: 4 * u }]}>
          {[0, 1, 2].map((i) => (
            <View key={i} style={[styles.dots, { gap: 3 * u }]}>
              <View style={[line, { width: 3 * u, height: 3 * u }]} />
              <View style={[line, { width: 13 * u, height: 3 * u }]} />
            </View>
          ))}
        </View>
      );
    case 'check-in':
      return (
        <View style={[box, styles.corners, { gap: 3 * u }]}>
          {[0, 1, 2].map((i) => (
            <View key={i} style={{ width: 9 * u, height: 9 * u, borderWidth: 2 * u, borderColor: color, borderRadius: 2 * u }} />
          ))}
          <View style={[line, { width: 5 * u, height: 5 * u }]} />
        </View>
      );
    case 'membership':
      return (
        <View style={[box, styles.center]}>
          <View style={{ width: 22 * u, height: 16 * u, borderWidth: 2 * u, borderColor: color, borderRadius: 4 * u }}>
            <View style={[line, { height: 3 * u, marginTop: 2.5 * u, borderRadius: 0 }]} />
          </View>
        </View>
      );
    case 'profile':
      return (
        <View style={[box, styles.center, { gap: 2 * u }]}>
          <View style={{ width: 9 * u, height: 9 * u, borderRadius: 5 * u, borderWidth: 2 * u, borderColor: color }} />
          <View
            style={{
              width: 18 * u,
              height: 8 * u,
              borderTopLeftRadius: 9 * u,
              borderTopRightRadius: 9 * u,
              borderWidth: 2 * u,
              borderBottomWidth: 0,
              borderColor: color,
            }}
          />
        </View>
      );
  }
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center' },
  corners: { flexDirection: 'row', flexWrap: 'wrap', alignContent: 'center', justifyContent: 'flex-start', paddingLeft: 1 },
  dots: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center' },
});
