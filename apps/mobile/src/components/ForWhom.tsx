import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text } from 'react-native';
import { useGym } from '@/lib/gym';
import { theme } from '@/lib/theme';

/** In the header of every screen of someone who acts for children: whom it is about, and on the tabs the way to switch. */
export function ForWhom({ canSwitch = false }: { canSwitch?: boolean }) {
  const { family, child } = useGym();
  const router = useRouter();
  if (family.children.length === 0) return null;
  const name = child ? `For ${child.firstName}` : 'For me';
  if (!canSwitch) return child ? <Text style={[styles.name, styles.plain]}>{name}</Text> : null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${name}. Switch person`}
      onPress={() => router.push('/person')}
      style={({ pressed }) => [styles.button, child && styles.child, pressed && styles.pressed]}
    >
      <Text style={[styles.name, child && styles.childName]}>{name}</Text>
    </Pressable>
  );
}

const { color, radius, space, font } = theme;
const styles = StyleSheet.create({
  button: { minHeight: 36, justifyContent: 'center', marginRight: space.lg, paddingHorizontal: space.md, borderWidth: 1, borderColor: color.brandInk, borderRadius: radius.md },
  child: { backgroundColor: color.brand },
  pressed: { opacity: 0.75 },
  name: { fontSize: font.size.sm, fontWeight: '600', color: color.brandInk },
  childName: { color: color.brandText },
  plain: { marginRight: space.lg },
});
