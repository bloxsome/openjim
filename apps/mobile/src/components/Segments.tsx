import { Pressable, ScrollView, StyleSheet, Text } from 'react-native';
import { theme } from '@/lib/theme';

/** A few short choices side by side; scrolls sideways when they do not fit. */
export function Segments<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Array<{ id: T; name: string }>;
  value: T | null;
  onChange: (id: T) => void;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={styles.strip}
      contentContainerStyle={styles.row}
    >
      {options.map((o) => {
        const selected = o.id === value;
        return (
          <Pressable
            key={o.id}
            accessibilityRole="radio"
            accessibilityLabel={o.name}
            accessibilityState={{ selected, checked: selected }}
            // The web build does not turn accessibilityState into ARIA, so say it this way too.
            aria-checked={selected}
            onPress={() => onChange(o.id)}
            style={({ pressed }) => [styles.option, selected && styles.selected, pressed && styles.pressed]}
          >
            <Text style={[styles.text, selected && styles.selectedText]}>{o.name}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const { color, radius, space, font } = theme;
const styles = StyleSheet.create({
  strip: { flexGrow: 0 },
  row: { gap: space.sm },
  option: {
    minHeight: 44,
    minWidth: 56,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.lg,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: radius.md,
    backgroundColor: color.surface,
  },
  selected: { backgroundColor: color.brand, borderColor: color.brand },
  pressed: { opacity: 0.75 },
  text: { fontSize: font.size.md, fontWeight: '600', color: color.text },
  selectedText: { color: color.brandText },
});
