import { Pressable, ScrollView, Text } from 'react-native';
import { makeStyles } from '@/lib/theme';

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
  const styles = useStyles();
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

const useStyles = makeStyles(({ color, radius, space, type, touch }) => ({
  strip: { flexGrow: 0 },
  row: { gap: space.sm },
  option: {
    minHeight: touch,
    minWidth: 56,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.lg,
    borderWidth: 1,
    borderColor: color.borderStrong,
    borderRadius: radius.md,
    backgroundColor: color.surface,
  },
  selected: { backgroundColor: color.brand, borderColor: color.brandInk },
  pressed: { opacity: 0.7 },
  text: { ...type.strong, color: color.text },
  selectedText: { fontWeight: '700', color: color.brandText },
}));
