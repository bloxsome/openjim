import { CANCEL_REASON_KEYS } from '@openjim/contracts/reports';
import { useRouter } from 'expo-router';
import { Text, View } from 'react-native';
import { Badge, Button, Card, Choice, Muted, Row } from '@/components/ui';
import { unwrap, type BillingSettings, type PaymentMethod, type Plan, type Subscription } from '@/lib/api';
import { CANCEL_REASONS, type CancelReason } from '@/lib/cancelReasons';
import { confirm } from '@/lib/confirm';
import { dateIn, methodLabel, money, statusLabel } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { changeablePlans } from '@/lib/plans';
import { useSession } from '@/lib/session';
import { makeStyles } from '@/lib/theme';
import { CardHead } from './CardHead';

type Hold = NonNullable<Subscription['hold']>;
/** Runs one action of the screen, shows the sentence it answers with, and loads the memberships again. */
export type Act = (name: string, action: () => Promise<string>) => Promise<boolean>;
/** The membership being canceled, and why. */
export interface Canceling {
  id: string;
  reason?: CancelReason;
}

const statusTone = { active: 'success', past_due: 'danger', canceled: 'neutral', expired: 'neutral' } as const;

/** A membership by its plan, with the name of whom it is for unless that is the person the app is about. */
export const membershipName = (s: Subscription, personId: string) => (s.personId === personId ? s.planName : `${s.personName}: ${s.planName}`);

const holdDates = (hold: Hold, zone: string) =>
  hold.endsAt ? `${dateIn(hold.startsAt, zone)} to ${dateIn(hold.endsAt, zone)}` : `From ${dateIn(hold.startsAt, zone)} until it is ended`;

const paidUntil = (s: Subscription) => (s.currentPeriodEnd ? dateIn(s.currentPeriodEnd, s.timezone) : 'the end of the period you have paid for');

/** When it renews, ends or expires. A hold without an end leaves that open. */
function outlook(s: Subscription): { label: string; value: string } {
  const at = s.currentPeriodEnd && dateIn(s.currentPeriodEnd, s.timezone);
  if (s.kind !== 'recurring') return { label: 'Expires', value: at ?? 'Never' };
  if (s.cancelAtPeriodEnd) return { label: 'Ends', value: at ? `Cancels on ${at}` : 'Cancels at the end of the period' };
  return { label: 'Renews', value: at && s.renewalAmount !== null ? `${at} · ${money(s.renewalAmount, s.currency)}` : 'After the hold' };
}

function billedTo(s: Subscription, methods: PaymentMethod[]): string {
  if (s.paidBy && !methods.some((m) => m.id === s.paymentMethodId)) return s.paidBy.name;
  if (!s.paymentMethodId) return 'No saved payment method';
  const method = methods.find((m) => m.id === s.paymentMethodId);
  return method ? methodLabel(method) : 'A payment method you removed';
}

interface Props {
  subscription: Subscription;
  methods: PaymentMethod[];
  plans: Plan[];
  settings: BillingSettings | undefined;
  /** The action in flight on the screen, if any. */
  busy: string | null;
  act: Act;
  /** Whether its payment method is being changed. */
  changing: boolean;
  onChanging: (changing: boolean) => void;
  /** Set while this membership is the one being canceled. */
  canceling: Canceling | null;
  onCanceling: (canceling: Canceling | null) => void;
}

/** One membership, with what whoever looks at it can do about it. */
export function MembershipCard({ subscription: s, methods, plans, settings, busy, act, changing, onChanging, canceling, onCanceling }: Props) {
  const styles = useStyles();
  const { api } = useSession();
  const { orgId, gym, child, mayPay, family } = useGym();
  const personId = child?.personId ?? gym.personId;
  /** A change of plan is up to whoever pays. */
  const decides = s.paidBy ? s.paidBy.personId === gym.personId : mayPay || !family.payer;

  const resume = () =>
    act(`resume:${s.id}`, async () => {
      await unwrap(api.POST('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/resume', { params: { path: { orgId, subscriptionId: s.id } } }));
      return `${s.planName} will keep renewing.`;
    });

  return (
    <Card tone={s.status === 'past_due' ? 'danger' : undefined}>
      <CardHead name={membershipName(s, personId)}>
        <Badge {...(s.hold?.status === 'active' ? { label: 'On hold', tone: 'neutral' } : { label: statusLabel(s.status), tone: statusTone[s.status] })} />
      </CardHead>
      <Facts subscription={s} methods={methods} decides={decides} />

      {s.kind === 'recurring' && s.cancelAtPeriodEnd ? (
        <Button
          label="Keep my membership"
          busyLabel="Saving…"
          accessibilityLabel={`Undo cancellation of ${s.planName}`}
          busy={busy === `resume:${s.id}`}
          disabled={busy !== null}
          onPress={() => void resume()}
        />
      ) : null}

      {changing ? (
        <MethodChooser subscription={s} methods={methods} busy={busy} act={act} onDone={() => onChanging(false)} />
      ) : canceling && !s.cancelAtPeriodEnd ? (
        <CancelPanel subscription={s} busy={busy} act={act} canceling={canceling} onCanceling={onCanceling} />
      ) : s.kind === 'recurring' ? (
        <View style={styles.actions}>
          {s.personId === personId ? <HoldAction subscription={s} busy={busy} act={act} memberHolds={settings?.memberHolds ?? 'off'} /> : null}
          {settings && decides ? <PlanActions subscription={s} busy={busy} act={act} canChange={changeablePlans(s, settings, plans).length > 0} /> : null}
          {mayPay ? <Button label="Change payment method" variant="secondary" disabled={busy !== null} onPress={() => onChanging(true)} /> : null}
          {!s.cancelAtPeriodEnd ? <Button label="Cancel membership" variant="danger" disabled={busy !== null} onPress={() => onCanceling({ id: s.id })} /> : null}
        </View>
      ) : null}
    </Card>
  );
}

function Facts({ subscription: s, methods, decides }: { subscription: Subscription; methods: PaymentMethod[]; decides: boolean }) {
  const { gym } = useGym();
  return (
    <>
      {new Date(s.startedAt) > new Date() ? <Row label="Starts" value={dateIn(s.startedAt, s.timezone)} /> : null}
      {s.hold ? <Row label={s.hold.status === 'requested' ? 'Hold asked for' : 'On hold'} value={holdDates(s.hold, s.timezone)} /> : null}
      {s.nextPlan ? <Row label="Changes to" value={`${s.nextPlan.name} when it renews`} /> : null}
      {s.nextPlan && !(s.nextPlan.byMember && decides) ? <Row label="Planned by" value={s.nextPlan.byName ?? (s.nextPlan.byMember ? 'The member' : gym.orgName)} /> : null}
      <Row {...outlook(s)} />
      {s.kind === 'recurring' || s.paymentMethodId ? <Row label={s.kind === 'recurring' ? 'Billed to' : 'Paid with'} value={billedTo(s, methods)} /> : null}
      <Row label="Classes" value={s.creditsRemaining === null ? 'Unlimited' : `${s.creditsRemaining} ${s.creditsRemaining === 1 ? 'credit' : 'credits'} remaining`} />
    </>
  );
}

interface PartProps {
  subscription: Subscription;
  busy: string | null;
  act: Act;
}

function MethodChooser({ subscription: s, methods, busy, act, onDone }: PartProps & { methods: PaymentMethod[]; onDone: () => void }) {
  const styles = useStyles();
  const { api } = useSession();
  const { orgId } = useGym();
  const change = (method: PaymentMethod) =>
    act(`method:${s.id}`, async () => {
      const updated = await unwrap(
        api.PUT('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/payment-method', {
          params: { path: { orgId, subscriptionId: s.id } },
          body: { paymentMethodId: method.id },
        }),
      );
      onDone();
      return updated.status === 'past_due'
        ? `${s.planName} is now billed to ${methodLabel(method)}, but the overdue payment has not gone through yet.`
        : `${s.planName} is now billed to ${methodLabel(method)}.`;
    });
  return (
    <View style={styles.changer}>
      <Text style={styles.label}>Charge this membership to</Text>
      {methods.length === 0 ? <Muted>You have no saved payment method. Add one below, then choose it here.</Muted> : null}
      {methods.map((m) => (
        <Choice
          key={m.id}
          label={methodLabel(m)}
          detail={[m.id === s.paymentMethodId ? 'Current' : null, m.isDefault ? 'Default' : null].filter(Boolean).join(' · ') || undefined}
          selected={m.id === s.paymentMethodId}
          disabled={busy !== null}
          onPress={() => void change(m)}
        />
      ))}
      <Button label="Done" variant="link" disabled={busy !== null} onPress={onDone} />
    </View>
  );
}

function CancelPanel({ subscription: s, busy, act, canceling, onCanceling }: PartProps & { canceling: Canceling; onCanceling: (canceling: Canceling | null) => void }) {
  const styles = useStyles();
  const { api } = useSession();
  const { orgId } = useGym();
  const { reason } = canceling;
  const cancel = () =>
    act(`cancel:${s.id}`, async () => {
      await unwrap(
        api.POST('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/cancel', {
          params: { path: { orgId, subscriptionId: s.id } },
          body: { atPeriodEnd: true, ...(reason ? { reason } : {}) },
        }),
      );
      onCanceling(null);
      return `${s.planName} will end on ${paidUntil(s)}.`;
    });
  return (
    <View style={styles.changer}>
      <Text style={styles.text}>You keep your membership until {paidUntil(s)} and will not be charged again. You can undo this before then.</Text>
      <Text style={styles.label}>Why are you canceling? (optional)</Text>
      {CANCEL_REASON_KEYS.map((r) => (
        <Choice key={r} label={CANCEL_REASONS[r]} selected={reason === r} disabled={busy !== null} onPress={() => onCanceling(reason === r ? { id: s.id } : { id: s.id, reason: r })} />
      ))}
      <Button label="Cancel membership" busyLabel="Canceling…" variant="danger" busy={busy === `cancel:${s.id}`} disabled={busy !== null} onPress={() => void cancel()} />
      <Button label="Keep membership" variant="secondary" disabled={busy !== null} onPress={() => onCanceling(null)} />
    </View>
  );
}

/** Puts the membership on hold or ends its hold, as far as the gym lets members do that themselves. */
function HoldAction({ subscription: s, busy, act, memberHolds }: PartProps & { memberHolds: BillingSettings['memberHolds'] }) {
  const { api } = useSession();
  const { orgId } = useGym();
  const router = useRouter();
  const { hold } = s;

  const endHold = async (ending: Hold) => {
    const asked = ending.status === 'requested';
    const begun = new Date(ending.startsAt) <= new Date();
    const ok = await confirm({
      title: asked ? 'Withdraw your request?' : begun ? 'End the hold now?' : 'Call off the hold?',
      message: asked || !begun ? `${s.planName} runs on as usual.` : `${s.planName} runs again from now on, and the paid days that were left are added.`,
      confirmLabel: asked ? 'Withdraw' : begun ? 'End hold' : 'Call it off',
      cancelLabel: 'Keep as is',
    });
    if (!ok) return;
    void act(`hold:${s.id}`, async () => {
      await unwrap(api.POST('/v1/my/orgs/{orgId}/holds/{holdId}/end', { params: { path: { orgId, holdId: ending.id } } }));
      return asked ? 'Your request was withdrawn.' : `${s.planName} is not on hold any more.`;
    });
  };

  if (memberHolds === 'off' || (hold && hold.status !== 'requested' && memberHolds !== 'start')) return null;
  if (!hold) {
    return (
      <Button
        label={memberHolds === 'request' ? 'Ask for a hold' : 'Put on hold'}
        variant="secondary"
        disabled={busy !== null}
        onPress={() => router.push({ pathname: '/hold/[subscriptionId]', params: { subscriptionId: s.id } })}
      />
    );
  }
  return (
    <Button
      label={hold.status === 'requested' ? 'Withdraw request' : 'End hold'}
      variant="secondary"
      busy={busy === `hold:${s.id}`}
      disabled={busy !== null}
      onPress={() => void endHold(hold)}
    />
  );
}

/** Changes the plan, or withdraws a change the member planned. `canChange` is whether there is a plan to change to. */
function PlanActions({ subscription: s, busy, act, canChange }: PartProps & { canChange: boolean }) {
  const { api } = useSession();
  const { orgId } = useGym();
  const router = useRouter();
  const planned = s.nextPlan?.byMember ? s.nextPlan.name : null;

  const withdraw = async (to: string) => {
    const ok = await confirm({
      title: 'Withdraw the change?',
      message: `${s.planName} renews as before and does not change to ${to}.`,
      confirmLabel: 'Withdraw',
      cancelLabel: 'Keep as is',
    });
    if (!ok) return;
    void act(`plan:${s.id}`, async () => {
      await unwrap(api.DELETE('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/plan-switch', { params: { path: { orgId, subscriptionId: s.id } } }));
      return `${s.planName} stays as it is.`;
    });
  };

  return (
    <>
      {canChange ? (
        <Button
          label="Change plan"
          variant="secondary"
          disabled={busy !== null}
          onPress={() => router.push({ pathname: '/change-plan/[subscriptionId]', params: { subscriptionId: s.id } })}
        />
      ) : null}
      {planned ? <Button label="Withdraw change" variant="secondary" busy={busy === `plan:${s.id}`} disabled={busy !== null} onPress={() => void withdraw(planned)} /> : null}
    </>
  );
}

const useStyles = makeStyles(({ color, space, font }) => ({
  text: { fontSize: font.size.md, color: color.text, lineHeight: 21 },
  label: { fontSize: font.size.sm, fontWeight: '600', color: color.text },
  actions: { gap: space.sm, marginTop: space.xs },
  changer: { gap: space.sm, marginTop: space.xs },
}));
