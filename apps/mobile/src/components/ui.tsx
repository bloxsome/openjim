import type { ColorToken } from '@openjim/ui';
import { useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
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
import { spoken } from '@/lib/spoken';
import { makeStyles, useTheme } from '@/lib/theme';
import type { Query } from '@/lib/useQuery';

type Tone = 'neutral' | 'brand' | 'success' | 'danger' | 'warning';
/** A tone as text or an outline, and as the wash behind it. */
const TONE_INK: Record<Tone, ColorToken> = { neutral: 'borderStrong', brand: 'brandInk', success: 'success', danger: 'danger', warning: 'warning' };
const TONE_WASH: Record<Tone, ColorToken> = { neutral: 'surfaceSunken', brand: 'brandSoft', success: 'successSoft', danger: 'dangerSoft', warning: 'warningSoft' };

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
  const styles = useStyles();
  const buttonStyles = useButtonStyles();
  const buttonText = useButtonTextStyles();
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
  const { color } = useTheme();
  const styles = useStyles();
  return <View style={[styles.card, tone && { borderColor: color[TONE_INK[tone]] }, style]}>{children}</View>;
}

export function SectionTitle({ children }: { children: string }) {
  const styles = useStyles();
  return (
    <Text accessibilityRole="header" style={styles.section}>
      {children}
    </Text>
  );
}

export function Muted({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  const styles = useStyles();
  return <Text style={[styles.muted, style]}>{children}</Text>;
}

export function Badge({ label, tone = 'neutral' }: { label: string; tone?: Tone }) {
  const { color } = useTheme();
  const styles = useStyles();
  return (
    <View style={[styles.badge, { backgroundColor: color[TONE_WASH[tone]] }]}>
      <Text style={[styles.badgeText, { color: tone === 'neutral' ? color.text : color[TONE_INK[tone]] }]}>{label}</Text>
    </View>
  );
}

/** An inline message. `danger` is announced to screen readers as an alert. */
export function Notice({ tone = 'neutral', title, children, action }: { tone?: Tone; title?: string; children?: ReactNode; action?: ReactNode }) {
  const { color } = useTheme();
  const styles = useStyles();
  return (
    <View
      accessibilityRole={tone === 'danger' ? 'alert' : undefined}
      style={[styles.notice, { borderColor: color[TONE_INK[tone]], backgroundColor: color[TONE_WASH[tone]] }]}
    >
      {title ? <Text style={[styles.noticeTitle, tone !== 'neutral' && { color: color[TONE_INK[tone]] }]}>{title}</Text> : null}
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

/** Why what a query loads is missing or out of date, with the button that asks again. Renders nothing when there is no error. */
export function QueryError({ query }: { query: Pick<Query<unknown>, 'error' | 'reload'> }) {
  return <ErrorNotice error={query.error} action={<Button label="Try again" variant="secondary" onPress={() => void query.reload()} />} />;
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  const { color } = useTheme();
  const styles = useStyles();
  return (
    <View style={styles.center} accessibilityRole="progressbar" accessibilityLabel={label}>
      <ActivityIndicator color={color.brandInk} />
      <Text style={styles.muted}>{label}</Text>
    </View>
  );
}

/** Nothing to show: says so, and what to do next (in words, or with `action`). */
export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  const styles = useStyles();
  return (
    <View style={styles.empty}>
      <Text style={styles.emptyTitle}>{title}</Text>
      {children ? <Text style={[styles.muted, styles.emptyText]}>{children}</Text> : null}
      {action ? <View style={styles.emptyAction}>{action}</View> : null}
    </View>
  );
}

const MAX_PLATES = 16;
const fullLabel = (waitlist: number) => (waitlist > 0 ? `Full, ${waitlist} waiting` : 'Full');

/** What `Capacity` shows, for the name of a control it is on. */
export const capacityLabel = ({ booked, capacity, waitlist = 0 }: { booked: number; capacity: number; waitlist?: number }) =>
  capacity <= 0 ? `${booked} booked` : spoken(`${booked} / ${capacity}`, booked >= capacity && fullLabel(waitlist));

/**
 * How full a class is, drawn as plates on a bar: one plate per place up to sixteen, one bar beyond that.
 * The count is always written beside it; `caption` replaces the count where other words say it better.
 */
export function Capacity({ booked, capacity, waitlist = 0, caption, style }: { booked: number; capacity: number; waitlist?: number; caption?: string; style?: StyleProp<ViewStyle> }) {
  const { color } = useTheme();
  const styles = useStyles();
  if (capacity <= 0) return <Text style={styles.capacityCount}>{caption ?? `${booked} booked`}</Text>;
  const full = booked >= capacity;
  const fill = { backgroundColor: full ? color.warning : color.brand };
  return (
    <View style={[styles.capacity, style]}>
      {caption ? null : (
        <Text style={styles.capacityCount}>
          {booked}
          <Text style={styles.capacityOf}> / {capacity}</Text>
        </Text>
      )}
      <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.plates}>
        {capacity <= MAX_PLATES ? (
          Array.from({ length: capacity }, (_, i) => <View key={i} style={[styles.plate, i < booked && fill]} />)
        ) : (
          <View style={styles.plate}>
            <View style={[styles.plateFill, fill, { width: `${Math.min(1, booked / capacity) * 100}%` }]} />
          </View>
        )}
      </View>
      {caption ? <Text style={[styles.muted, full && styles.capacityFull]}>{caption}</Text> : null}
      {full && !caption ? <Badge label={fullLabel(waitlist)} tone="warning" /> : null}
    </View>
  );
}

/** A labelled value, e.g. in a details list. */
export function Row({ label, value }: { label: string; value: string }) {
  const styles = useStyles();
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
  const { color } = useTheme();
  const styles = useStyles();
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
  const styles = useStyles();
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

export function Field({ label, hint, style, onFocus, onBlur, ...input }: FieldProps) {
  const { color } = useTheme();
  const styles = useStyles();
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={color.textMuted}
        style={[styles.input, focused && styles.inputFocused, style]}
        onFocus={(event) => {
          setFocused(true);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          onBlur?.(event);
        }}
        {...input}
      />
      {hint ? <Text style={styles.muted}>{hint}</Text> : null}
    </View>
  );
}

/** One choice in a single-select list. */
export function Choice({ label, detail, selected, onPress, disabled }: { label: string; detail?: string; selected: boolean; onPress: () => void; disabled?: boolean }) {
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={spoken(label, detail)}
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

/** An on/off setting with its label. */
export function SwitchRow({ label, hint, value, onChange, disabled }: { label: string; hint?: string; value: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  const { color, scheme } = useTheme();
  const styles = useStyles();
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
        // Light in both schemes: on a dark screen a dark thumb looks like a hole in the track.
        thumbColor={value ? color.brandText : scheme === 'dark' ? color.text : color.surface}
        trackColor={{ true: color.brand, false: color.borderStrong }}
        // The web build colors the thumb of a switch that is on separately, in teal unless told otherwise.
        {...(Platform.OS === 'web' ? { activeThumbColor: color.brandText } : {})}
      />
    </View>
  );
}

const useStyles = makeStyles(({ color, radius, space, type, touch, elevation }) => ({
  button: {
    minHeight: touch,
    borderRadius: radius.lg,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'transparent',
  },
  buttonText: { ...type.strong, fontWeight: '700', textAlign: 'center' },
  off: { opacity: 0.45 },
  pressed: { opacity: 0.7 },
  card: {
    backgroundColor: color.surface,
    borderColor: color.border,
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: space.lg,
    gap: space.sm,
    boxShadow: elevation.sm,
  },
  section: { ...type.heading, color: color.text, marginTop: space.lg },
  muted: { ...type.small, color: color.textMuted },
  badge: { alignSelf: 'flex-start', borderRadius: radius.sm, paddingHorizontal: space.sm, paddingVertical: 3 },
  badgeText: { ...type.small, fontWeight: '600' },
  notice: { borderWidth: 1, borderRadius: radius.md, padding: space.md, gap: space.sm },
  noticeTitle: { ...type.strong, fontWeight: '700', color: color.text },
  noticeText: { ...type.body, color: color.text },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.sm, padding: space.xxl, backgroundColor: color.background },
  empty: { alignItems: 'center', paddingVertical: space.xl, paddingHorizontal: space.lg, gap: space.xs, borderRadius: radius.lg, backgroundColor: color.surfaceSunken },
  emptyTitle: { ...type.strong, color: color.text, textAlign: 'center' },
  emptyText: { textAlign: 'center' },
  emptyAction: { alignSelf: 'stretch', marginTop: space.sm },
  capacity: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  capacityCount: { ...type.strong, ...type.figures, color: color.text },
  capacityFull: { color: color.warning, fontWeight: '600' },
  capacityOf: { fontWeight: '400', color: color.textMuted },
  plates: { flexDirection: 'row', alignItems: 'stretch', gap: 1, width: 72, height: 12 },
  plate: { flex: 1, borderRadius: 2, backgroundColor: color.border, overflow: 'hidden' },
  plateFill: { position: 'absolute', left: 0, top: 0, bottom: 0 },
  row: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: space.md, paddingVertical: space.xs },
  rowValue: { ...type.body, color: color.text, flexShrink: 1, textAlign: 'right' },
  screen: { flex: 1, backgroundColor: color.background },
  screenContent: { padding: space.lg, paddingBottom: space.xxl },
  column: { width: '100%', maxWidth: 640, alignSelf: 'center', gap: space.md },
  middle: { justifyContent: 'center' },
  centered: { width: '100%', maxWidth: 480, alignSelf: 'center', padding: space.xl, gap: space.lg },
  centeredTitle: { ...type.display, color: color.text },
  field: { gap: space.xs },
  label: { ...type.small, fontWeight: '600', color: color.text },
  input: {
    minHeight: touch,
    backgroundColor: color.surface,
    borderColor: color.borderStrong,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    fontSize: type.body.fontSize,
    color: color.text,
  },
  inputFocused: { borderColor: color.brandInk },
  choice: {
    minHeight: touch,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: radius.md,
    backgroundColor: color.surface,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  choiceSelected: { borderColor: color.brandInk, backgroundColor: color.brandSoft },
  choiceText: { flex: 1 },
  choiceLabel: { ...type.strong, color: color.text },
  switchRow: { minHeight: touch, flexDirection: 'row', alignItems: 'center', gap: space.md },
  switchLabel: { ...type.body, color: color.text },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: color.borderStrong, alignItems: 'center', justifyContent: 'center' },
  radioSelected: { borderColor: color.brandInk },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: color.brandInk },
}));

const useButtonStyles = makeStyles(({ color, space }) => ({
  primary: { backgroundColor: color.brand },
  secondary: { backgroundColor: color.surface, borderColor: color.borderStrong },
  danger: { backgroundColor: color.surface, borderColor: color.danger },
  link: { minHeight: 44, paddingHorizontal: space.sm },
}));
const useButtonTextStyles = makeStyles(({ color }) => ({
  primary: { color: color.brandText },
  secondary: { color: color.text },
  danger: { color: color.danger },
  link: { color: color.brandInk },
}));

/** Text styles for screens, so a class name or a page title looks the same everywhere. */
export const useTextStyles = makeStyles(({ color, type }) => ({
  display: { ...type.display, color: color.text },
  title: { ...type.title, color: color.text },
  heading: { ...type.heading, color: color.text },
  name: { ...type.strong, color: color.text },
  body: { ...type.body, color: color.text },
  muted: { ...type.small, color: color.textMuted },
}));

/** A pressable row that stands as a card of its own, e.g. a class in a day's list. */
export const useSurfaceStyles = makeStyles(({ color, radius, space }) => ({
  item: {
    minHeight: 64,
    backgroundColor: color.surface,
    borderColor: color.border,
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: space.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
  },
  pressed: { opacity: 0.7 },
}));
