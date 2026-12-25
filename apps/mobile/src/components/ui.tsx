import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { theme } from '@/lib/theme';

const { color, radius, space, font, elevation } = theme;

type Tone = 'neutral' | 'brand' | 'success' | 'danger';
/** A tone as text or an outline, and as the wash behind it. */
const toneColor: Record<Tone, string> = { neutral: color.borderStrong, brand: color.brandInk, success: color.success, danger: color.danger };
const toneWash: Record<Tone, string> = { neutral: color.surfaceSunken, brand: color.brandSoft, success: color.successSoft, danger: color.dangerSoft };

// Buttons ---------------------------------------------------------------------

interface ButtonProps {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'danger' | 'link';
  /** Shows progress and blocks presses. */
  busy?: boolean;
  busyLabel?: string;
  disabled?: boolean;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

export function Button({ label, onPress, variant = 'primary', busy = false, busyLabel, disabled = false, accessibilityLabel, style }: ButtonProps) {
  const off = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: off, busy }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [styles.button, buttonStyles[variant], off && styles.off, pressed && styles.pressed, style]}
    >
      <Text style={[styles.buttonText, buttonText[variant]]}>{busy ? (busyLabel ?? `${label}…`) : label}</Text>
    </Pressable>
  );
}

// Text and layout -------------------------------------------------------------

export function Card({ children, style, tone }: { children: ReactNode; style?: StyleProp<ViewStyle>; tone?: Tone }) {
  return <View style={[styles.card, tone && { borderColor: toneColor[tone] }, style]}>{children}</View>;
}

export function SectionTitle({ children }: { children: string }) {
  return (
    <Text accessibilityRole="header" style={styles.section}>
      {children}
    </Text>
  );
}

export function Muted({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text style={[styles.muted, style]}>{children}</Text>;
}

export function Badge({ label, tone = 'neutral' }: { label: string; tone?: Tone }) {
  return (
    <View style={[styles.badge, { backgroundColor: toneWash[tone] }]}>
      <Text style={[styles.badgeText, { color: tone === 'neutral' ? color.text : toneColor[tone] }]}>{label}</Text>
    </View>
  );
}

/** An inline message. `danger` is announced to screen readers as an alert. */
export function Notice({ tone = 'neutral', title, children, action }: { tone?: Tone; title?: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <View
      accessibilityRole={tone === 'danger' ? 'alert' : undefined}
      style={[styles.notice, { borderColor: toneColor[tone], backgroundColor: toneWash[tone] }]}
    >
      {title ? <Text style={[styles.noticeTitle, tone !== 'neutral' && { color: toneColor[tone] }]}>{title}</Text> : null}
      {children ? <Text style={styles.noticeText}>{children}</Text> : null}
      {action}
    </View>
  );
}

/** Shows a failed request's message; renders nothing when there is no error. */
export function ErrorNotice({ error, action }: { error: { message: string } | null | undefined; action?: ReactNode }) {
  if (!error) return null;
  return (
    <Notice tone="danger" action={action}>
      {error.message}
    </Notice>
  );
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <View style={styles.center} accessibilityRole="progressbar" accessibilityLabel={label}>
      <ActivityIndicator color={color.brandInk} />
      <Text style={styles.muted}>{label}</Text>
    </View>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <View style={styles.empty}>
      <Text style={styles.emptyTitle}>{title}</Text>
      {children ? <Text style={[styles.muted, styles.emptyText]}>{children}</Text> : null}
    </View>
  );
}

/** A labelled value, e.g. in a details list. */
export function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.muted}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

interface ScreenProps {
  children: ReactNode;
  /** Adds pull-to-refresh. */
  refreshing?: boolean;
  onRefresh?: () => void;
  footer?: ReactNode;
}

/** A scrolling page with the standard padding, capped to a readable width on tablets. */
export function Screen({ children, refreshing = false, onRefresh, footer }: ScreenProps) {
  return (
    <View style={styles.screen}>
      <ScrollView
        contentContainerStyle={styles.screenContent}
        keyboardShouldPersistTaps="handled"
        refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={color.brandInk} colors={[color.brandInk]} /> : undefined}
      >
        <View style={styles.column}>{children}</View>
      </ScrollView>
      {footer}
    </View>
  );
}

/** A message or a choice that takes the whole screen, outside any navigation. */
export function Centered({ title, children }: { title: string; children: ReactNode }) {
  return (
    <SafeAreaView style={[styles.screen, styles.middle]}>
      <View style={styles.centered}>
        <Text accessibilityRole="header" style={styles.centeredTitle}>
          {title}
        </Text>
        {children}
      </View>
    </SafeAreaView>
  );
}

// Forms -----------------------------------------------------------------------

interface FieldProps extends TextInputProps {
  label: string;
  hint?: string;
}

export function Field({ label, hint, style, ...input }: FieldProps) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput accessibilityLabel={label} placeholderTextColor={color.textMuted} style={[styles.input, style]} {...input} />
      {hint ? <Text style={styles.muted}>{hint}</Text> : null}
    </View>
  );
}

/** One choice in a single-select list. */
export function Choice({ label, detail, selected, onPress, disabled }: { label: string; detail?: string; selected: boolean; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ selected, checked: selected, disabled: !!disabled }}
      // The web build does not turn accessibilityState into ARIA, so say it this way too.
      aria-checked={selected}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.choice, selected && styles.choiceSelected, pressed && styles.pressed, disabled && styles.off]}
    >
      <View style={[styles.radio, selected && styles.radioSelected]}>{selected ? <View style={styles.radioDot} /> : null}</View>
      <View style={styles.choiceText}>
        <Text style={styles.choiceLabel}>{label}</Text>
        {detail ? <Text style={styles.muted}>{detail}</Text> : null}
      </View>
    </Pressable>
  );
}

// The web build colors the thumb of a switch that is on separately, in teal unless told otherwise.
const webSwitch = Platform.OS === 'web' ? { activeThumbColor: color.brandText } : {};

/** An on/off setting with its label. */
export function SwitchRow({ label, hint, value, onChange, disabled }: { label: string; hint?: string; value: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  return (
    <View style={styles.switchRow}>
      <View style={styles.choiceText}>
        <Text style={styles.switchLabel}>{label}</Text>
        {hint ? <Text style={styles.muted}>{hint}</Text> : null}
      </View>
      <Switch
        accessibilityLabel={label}
        accessibilityHint={hint}
        value={value}
        onValueChange={onChange}
        disabled={disabled}
        thumbColor={value ? color.brandText : color.surface}
        trackColor={{ true: color.brand, false: color.borderStrong }}
        {...webSwitch}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 48,
    borderRadius: radius.lg,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'transparent',
  },
  buttonText: { fontSize: font.size.md, fontWeight: font.weight.semibold, textAlign: 'center' },
  off: { opacity: 0.5 },
  pressed: { opacity: 0.75 },
  card: {
    backgroundColor: color.surface,
    borderColor: color.border,
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: space.lg,
    gap: space.sm,
    boxShadow: elevation.sm,
  },
  section: { fontSize: font.size.lg, fontWeight: font.weight.bold, color: color.text, marginTop: space.lg },
  muted: { fontSize: font.size.sm, color: color.textMuted, lineHeight: font.lineHeight.sm },
  badge: { alignSelf: 'flex-start', borderRadius: radius.full, paddingHorizontal: space.sm, paddingVertical: 2 },
  badgeText: { fontSize: font.size.xs, lineHeight: font.lineHeight.xs, fontWeight: font.weight.semibold },
  notice: { borderWidth: 1, borderRadius: radius.md, padding: space.md, gap: space.sm },
  noticeTitle: { fontSize: font.size.md, fontWeight: font.weight.bold, color: color.text },
  noticeText: { fontSize: font.size.md, color: color.text, lineHeight: font.lineHeight.md },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.sm, padding: space.xxl, backgroundColor: color.background },
  empty: { alignItems: 'center', paddingVertical: space.xxl, paddingHorizontal: space.lg, gap: space.xs },
  emptyTitle: { fontSize: font.size.md, fontWeight: font.weight.semibold, color: color.text, textAlign: 'center' },
  emptyText: { textAlign: 'center' },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: space.md, paddingVertical: space.xs },
  rowValue: { fontSize: font.size.md, color: color.text, flexShrink: 1, textAlign: 'right' },
  screen: { flex: 1, backgroundColor: color.background },
  screenContent: { padding: space.lg, paddingBottom: space.xxl },
  column: { width: '100%', maxWidth: 640, alignSelf: 'center', gap: space.md },
  middle: { justifyContent: 'center' },
  centered: { width: '100%', maxWidth: 480, alignSelf: 'center', padding: space.xl, gap: space.lg },
  centeredTitle: { fontSize: font.size.xl, fontWeight: font.weight.bold, color: color.text },
  field: { gap: space.xs },
  label: { fontSize: font.size.sm, fontWeight: font.weight.semibold, color: color.text },
  input: {
    minHeight: 48,
    backgroundColor: color.surface,
    borderColor: color.borderStrong,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    fontSize: font.size.md,
    color: color.text,
  },
  choice: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: radius.lg,
    backgroundColor: color.surface,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  choiceSelected: { borderColor: color.brandInk },
  choiceText: { flex: 1 },
  choiceLabel: { fontSize: font.size.md, color: color.text, fontWeight: font.weight.medium },
  switchRow: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: space.md },
  switchLabel: { fontSize: font.size.md, color: color.text, lineHeight: font.lineHeight.md },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: color.borderStrong, alignItems: 'center', justifyContent: 'center' },
  radioSelected: { borderColor: color.brandInk },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: color.brandInk },
});

const buttonStyles = StyleSheet.create({
  primary: { backgroundColor: color.brand },
  secondary: { backgroundColor: color.surface, borderColor: color.border },
  danger: { backgroundColor: color.surface, borderColor: color.danger },
  link: { minHeight: 44, paddingHorizontal: space.sm },
});
const buttonText = StyleSheet.create({
  primary: { color: color.brandText },
  secondary: { color: color.text },
  danger: { color: color.danger },
  link: { color: color.brandInk },
});
