import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { AddPaymentMethod } from '@/components/AddPaymentMethod';
import { HostedSetupReturn, useHostedSetupPending } from '@/components/HostedSetupReturn';
import { Badge, Button, Card, Choice, Empty, ErrorNotice, Loading, Muted, Notice, Row, Screen, SectionTitle } from '@/components/ui';
import { unwrap, type PaymentMethod, type Subscription } from '@/lib/api';
import { confirm } from '@/lib/confirm';
import { CANCEL_REASONS, type CancelReason } from '@/lib/cancelReasons';
import { dateIn, invoiceTone, methodLabel, money, planCredits, planLimits, planTax, planTerms, statusLabel } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { clearSetupOutcome } from '@/lib/hostedSetup';
import { changeablePlans } from '@/lib/plans';
import { useSession } from '@/lib/session';
import { theme } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { useQuery } from '@/lib/useQuery';

const live = (s: Subscription) => s.status === 'active' || s.status === 'past_due';
const statusTone = { active: 'success', past_due: 'danger', canceled: 'neutral', expired: 'neutral' } as const;

const holdDates = (hold: NonNullable<Subscription['hold']>, zone: string) =>
  hold.endsAt ? `${dateIn(hold.startsAt, zone)} to ${dateIn(hold.endsAt, zone)}` : `From ${dateIn(hold.startsAt, zone)} until it is ended`;

/** When it renews, ends or expires. A hold without an end leaves that open. */
function outlook(s: Subscription): { label: string; value: string } {
  const at = s.currentPeriodEnd && dateIn(s.currentPeriodEnd, s.timezone);
  if (s.kind !== 'recurring') return { label: 'Expires', value: at ?? 'Never' };
  if (s.cancelAtPeriodEnd) return { label: 'Ends', value: at ? `Cancels on ${at}` : 'Cancels at the end of the period' };
  return { label: 'Renews', value: at && s.renewalAmount !== null ? `${at} · ${money(s.renewalAmount, s.currency)}` : 'After the hold' };
}

export default function MembershipScreen() {
  const { api } = useSession();
  const { orgId, gym, child, mayPay, family } = useGym();
  const personId = child?.personId ?? gym.personId;
  const router = useRouter();
  const { busy, error, run } = useAction();
  const [done, setDone] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  /** The membership whose payment method is being changed. */
  const [changing, setChanging] = useState<string | null>(null);
  /** The membership being canceled, and why. */
  const [canceling, setCanceling] = useState<{ id: string; reason?: CancelReason } | null>(null);
  /** The member is on the payment provider's page, adding a method. */
  const awaitingProvider = useHostedSetupPending();

  const query = useQuery(`membership:${orgId}`, async () => {
    const params = { params: { path: { orgId } } };
    const [subscriptions, plans, methods, invoices, settings, paidFor] = await Promise.all([
      unwrap(api.GET('/v1/my/orgs/{orgId}/subscriptions', params)),
      unwrap(api.GET('/v1/my/orgs/{orgId}/plans', params)),
      unwrap(api.GET('/v1/my/orgs/{orgId}/payment-methods', params)),
      unwrap(api.GET('/v1/my/orgs/{orgId}/invoices', params)),
      unwrap(api.GET('/v1/my/orgs/{orgId}/billing-settings', params)),
      // What they pay for is about them, so it is on their own screen.
      child ? [] : unwrap(api.GET('/v1/my/orgs/{orgId}/paid-memberships', params)),
    ]);
    return { subscriptions, plans, methods, invoices, settings, paidFor };
  });

  if (query.loading) return <Loading label="Loading your membership…" />;
  const { subscriptions = [], plans = [], methods = [], invoices = [], settings, paidFor = [] } = query.data ?? {};
  const memberHolds = settings?.memberHolds ?? 'off';
  const current = subscriptions.filter(live);
  const past = subscriptions.filter((s) => !live(s));
  const pastDue = [...current, ...paidFor].filter((s) => s.status === 'past_due');

  const act = (name: string, action: () => Promise<string>) =>
    run(name, async () => {
      setDone(null);
      clearSetupOutcome();
      try {
        setDone(await action());
      } finally {
        await query.reload();
      }
    });

  const nameOf = (s: Subscription) => (s.personId === personId ? s.planName : `${s.personName}: ${s.planName}`);
  const paidUntil = (s: Subscription) => (s.currentPeriodEnd ? dateIn(s.currentPeriodEnd, s.timezone) : 'the end of the period you have paid for');

  const cancel = (s: Subscription, reason?: CancelReason) =>
    act(`cancel:${s.id}`, async () => {
      await unwrap(
        api.POST('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/cancel', {
          params: { path: { orgId, subscriptionId: s.id } },
          body: { atPeriodEnd: true, ...(reason ? { reason } : {}) },
        }),
      );
      setCanceling(null);
      return `${s.planName} will end on ${paidUntil(s)}.`;
    });

  const resume = (s: Subscription) =>
    act(`resume:${s.id}`, async () => {
      await unwrap(api.POST('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/resume', { params: { path: { orgId, subscriptionId: s.id } } }));
      return `${s.planName} will keep renewing.`;
    });

  const endHold = async (s: Subscription, hold: NonNullable<Subscription['hold']>) => {
    const asked = hold.status === 'requested';
    const begun = new Date(hold.startsAt) <= new Date();
    const ok = await confirm({
      title: asked ? 'Withdraw your request?' : begun ? 'End the hold now?' : 'Call off the hold?',
      message: asked || !begun ? `${s.planName} runs on as usual.` : `${s.planName} runs again from now on, and the paid days that were left are added.`,
      confirmLabel: asked ? 'Withdraw' : begun ? 'End hold' : 'Call it off',
      cancelLabel: 'Keep as is',
    });
    if (!ok) return;
    void act(`hold:${s.id}`, async () => {
      await unwrap(api.POST('/v1/my/orgs/{orgId}/holds/{holdId}/end', { params: { path: { orgId, holdId: hold.id } } }));
      return asked ? 'Your request was withdrawn.' : `${s.planName} is not on hold any more.`;
    });
  };

  const holdAction = (s: Subscription) => {
    const { hold } = s;
    if (memberHolds === 'off' || (hold && hold.status !== 'requested' && memberHolds !== 'start')) return null;
    if (!hold) {
      return (
        <Button
          label={memberHolds === 'request' ? 'Ask for a hold' : 'Put on hold'}
          variant="secondary"
          disabled={busy !== null}
          onPress={() => router.push({ pathname: '/hold/[subscriptionId]', params: { subscriptionId: s.id } })}
          style={styles.action}
        />
      );
    }
    const label = hold.status === 'requested' ? 'Withdraw request' : 'End hold';
    return <Button label={label} variant="secondary" busy={busy === `hold:${s.id}`} disabled={busy !== null} onPress={() => void endHold(s, hold)} style={styles.action} />;
  };

  const withdrawChange = async (s: Subscription, to: string) => {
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

  /** A change of plan is up to whoever pays. */
  const decides = (s: Subscription) => (s.paidBy ? s.paidBy.personId === gym.personId : mayPay || !family.payer);
  const planActions = (s: Subscription) => {
    if (!settings || !decides(s)) return null;
    const planned = s.nextPlan?.byMember ? s.nextPlan.name : null;
    return (
      <>
        {changeablePlans(s, settings, plans).length > 0 ? (
          <Button
            label="Change plan"
            variant="secondary"
            disabled={busy !== null}
            onPress={() => router.push({ pathname: '/change-plan/[subscriptionId]', params: { subscriptionId: s.id } })}
            style={styles.action}
          />
        ) : null}
        {planned ? (
          <Button label="Withdraw change" variant="secondary" busy={busy === `plan:${s.id}`} disabled={busy !== null} onPress={() => void withdrawChange(s, planned)} style={styles.action} />
        ) : null}
      </>
    );
  };

  const changeMethod = (s: Subscription, method: PaymentMethod) =>
    act(`method:${s.id}`, async () => {
      const updated = await unwrap(
        api.PUT('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/payment-method', {
          params: { path: { orgId, subscriptionId: s.id } },
          body: { paymentMethodId: method.id },
        }),
      );
      setChanging(null);
      return updated.status === 'past_due'
        ? `${s.planName} is now billed to ${methodLabel(method)}, but the overdue payment has not gone through yet.`
        : `${s.planName} is now billed to ${methodLabel(method)}.`;
    });

  const remove = async (method: PaymentMethod) => {
    const ok = await confirm({ title: `Remove ${methodLabel(method)}?`, confirmLabel: 'Remove', cancelLabel: 'Keep' });
    if (!ok) return;
    void act(`remove:${method.id}`, async () => {
      await unwrap(api.DELETE('/v1/my/orgs/{orgId}/payment-methods/{methodId}', { params: { path: { orgId, methodId: method.id } } }));
      return `${methodLabel(method)} was removed.`;
    });
  };

  const billedTo = (s: Subscription) => {
    if (s.paidBy && !methods.some((m) => m.id === s.paymentMethodId)) return s.paidBy.name;
    if (!s.paymentMethodId) return 'No saved payment method';
    const method = methods.find((m) => m.id === s.paymentMethodId);
    return method ? methodLabel(method) : 'A payment method you removed';
  };

  const startChanging = (s: Subscription) => {
    setChanging(s.id);
    if (methods.length === 0) setAdding(true);
  };

  const membershipCard = (s: Subscription) => (
    <Card key={s.id} tone={s.status === 'past_due' ? 'danger' : undefined}>
      <View style={styles.cardHead}>
        <Text style={styles.name}>{nameOf(s)}</Text>
        <Badge {...(s.hold?.status === 'active' ? { label: 'On hold', tone: 'neutral' } : { label: statusLabel(s.status), tone: statusTone[s.status] })} />
      </View>
      {new Date(s.startedAt) > new Date() ? <Row label="Starts" value={dateIn(s.startedAt, s.timezone)} /> : null}
      {s.hold ? <Row label={s.hold.status === 'requested' ? 'Hold asked for' : 'On hold'} value={holdDates(s.hold, s.timezone)} /> : null}
      {s.nextPlan ? <Row label="Changes to" value={`${s.nextPlan.name} when it renews`} /> : null}
      {s.nextPlan && !(s.nextPlan.byMember && decides(s)) ? <Row label="Planned by" value={s.nextPlan.byName ?? (s.nextPlan.byMember ? 'The member' : gym.orgName)} /> : null}
      <Row {...outlook(s)} />
      {s.kind === 'recurring' || s.paymentMethodId ? <Row label={s.kind === 'recurring' ? 'Billed to' : 'Paid with'} value={billedTo(s)} /> : null}
      <Row label="Classes" value={s.creditsRemaining === null ? 'Unlimited' : `${s.creditsRemaining} ${s.creditsRemaining === 1 ? 'credit' : 'credits'} remaining`} />

      {s.kind === 'recurring' && s.cancelAtPeriodEnd ? (
        <Button
          label="Keep my membership"
          busyLabel="Saving…"
          accessibilityLabel={`Undo cancellation of ${s.planName}`}
          busy={busy === `resume:${s.id}`}
          disabled={busy !== null}
          onPress={() => void resume(s)}
        />
      ) : null}

      {changing === s.id ? (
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
              onPress={() => void changeMethod(s, m)}
            />
          ))}
          <Button label="Done" variant="link" disabled={busy !== null} onPress={() => setChanging(null)} />
        </View>
      ) : canceling?.id === s.id && !s.cancelAtPeriodEnd ? (
        <View style={styles.changer}>
          <Text style={styles.text}>You keep your membership until {paidUntil(s)} and will not be charged again. You can undo this before then.</Text>
          <Text style={styles.label}>Why are you canceling? (optional)</Text>
          {(Object.keys(CANCEL_REASONS) as CancelReason[]).map((reason) => (
            <Choice
              key={reason}
              label={CANCEL_REASONS[reason]}
              selected={canceling.reason === reason}
              disabled={busy !== null}
              onPress={() => setCanceling(canceling.reason === reason ? { id: s.id } : { id: s.id, reason })}
            />
          ))}
          <Button
            label="Cancel membership"
            busyLabel="Canceling…"
            variant="danger"
            busy={busy === `cancel:${s.id}`}
            disabled={busy !== null}
            onPress={() => void cancel(s, canceling.reason)}
          />
          <Button label="Keep membership" variant="secondary" disabled={busy !== null} onPress={() => setCanceling(null)} />
        </View>
      ) : s.kind === 'recurring' ? (
        <View style={styles.actions}>
          {s.personId === personId ? holdAction(s) : null}
          {planActions(s)}
          {mayPay ? <Button label="Change payment method" variant="secondary" disabled={busy !== null} onPress={() => startChanging(s)} style={styles.action} /> : null}
          {!s.cancelAtPeriodEnd ? (
            <Button
              label="Cancel membership"
              variant="danger"
              disabled={busy !== null}
              onPress={() => setCanceling({ id: s.id })}
              style={styles.action}
            />
          ) : null}
        </View>
      ) : null}
    </Card>
  );

  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
      <ErrorNotice error={query.error} />
      {pastDue.map((s) => (
        <Notice
          key={s.id}
          tone="danger"
          title="Payment overdue"
          action={mayPay ? <Button label="Update payment method" onPress={() => startChanging(s)} disabled={busy !== null} /> : undefined}
        >
          We could not collect the payment for {nameOf(s)}. {mayPay ? 'Update the payment method to keep the membership.' : 'Whoever pays for it has to update the payment method.'}
        </Notice>
      ))}
      {done && !error ? <Notice tone="success">{done}</Notice> : null}
      <ErrorNotice error={error} />

      <SectionTitle>{child ? `${child.firstName}’s memberships` : 'My memberships'}</SectionTitle>
      {current.length === 0 ? <Empty title="No active membership">{mayPay ? `Choose a plan below to start booking classes at ${gym.orgName}.` : `Ask ${gym.orgName} about one.`}</Empty> : null}
      {current.map(membershipCard)}
      {paidFor.length > 0 ? <SectionTitle>Memberships you pay for</SectionTitle> : null}
      {paidFor.map(membershipCard)}
      {past.length > 0 ? (
        <Card>
          <Text style={styles.label}>Ended</Text>
          {past.slice(0, 5).map((s) => (
            <Row key={s.id} label={s.planName} value={`${statusLabel(s.status)}${s.endedAt ? ` ${dateIn(s.endedAt, s.timezone)}` : ''}`} />
          ))}
        </Card>
      ) : null}

      <SectionTitle>Plans</SectionTitle>
      {mayPay ? null : (
        <Notice title={family.payer ? `${family.payer.name} pays for your family` : 'Nobody is set up to pay for your family'}>
          {gym.orgName} can sell {child?.firstName} a plan at the front desk, or change who pays.
        </Notice>
      )}
      {plans.length === 0 ? <Empty title="No plans on sale">{gym.orgName} has no plans to buy in the app right now. Ask at the front desk.</Empty> : null}
      {plans.map((plan) => (
        <Card key={plan.id}>
          <View style={styles.cardHead}>
            <Text style={styles.name}>{plan.name}</Text>
            <Text style={styles.price}>{planTerms(plan)}</Text>
          </View>
          <Muted>{planCredits(plan)}</Muted>
          {planLimits(plan) ? <Muted>{planLimits(plan)}</Muted> : null}
          {planTax(plan) ? <Muted>{planTax(plan)}</Muted> : null}
          {plan.description ? <Text style={styles.text}>{plan.description}</Text> : null}
          {mayPay ? (
            <Button
              label="Buy"
              accessibilityLabel={`Buy ${plan.name}`}
              disabled={busy !== null}
              onPress={() => router.push({ pathname: '/plan/[planId]', params: { planId: plan.id } })}
            />
          ) : null}
        </Card>
      ))}

      <SectionTitle>{child ? 'Your own payment methods' : 'Payment methods'}</SectionTitle>
      {methods.length === 0 && !adding ? <Empty title="No payment method saved">Add one to buy a plan in the app.</Empty> : null}
      {methods.map((m) => (
        <Card key={m.id} style={styles.method}>
          <View style={styles.methodText}>
            <Text style={styles.name}>{methodLabel(m)}</Text>
            {m.isDefault ? <Muted>Default</Muted> : null}
          </View>
          <Button
            label="Remove"
            busyLabel="Removing…"
            accessibilityLabel={`Remove ${methodLabel(m)}`}
            variant="danger"
            busy={busy === `remove:${m.id}`}
            disabled={busy !== null}
            onPress={() => void remove(m)}
          />
        </Card>
      ))}
      <HostedSetupReturn
        onSaved={() => {
          setAdding(false);
          setDone(null);
          void query.reload();
        }}
      />
      {awaitingProvider ? null : adding ? (
        <AddPaymentMethod
          origin={{ screen: 'membership' }}
          onCancel={() => setAdding(false)}
          onAdded={async (m) => {
            setAdding(false);
            clearSetupOutcome();
            setDone(`${methodLabel(m)} was saved.`);
            await query.reload();
          }}
        />
      ) : (
        <Button
          label="Add payment method"
          variant="secondary"
          disabled={busy !== null}
          onPress={() => {
            clearSetupOutcome();
            setAdding(true);
          }}
        />
      )}

      <SectionTitle>Invoices</SectionTitle>
      {invoices.length === 0 ? <Empty title="No invoices yet">Each payment leaves an invoice here.</Empty> : null}
      {invoices.length > 0 ? (
        <Card>
          {invoices.map((invoice, i) => (
            <Pressable
              key={invoice.id}
              accessibilityRole="button"
              accessibilityLabel={`${invoice.description}, ${money(invoice.amount, invoice.currency)}, ${statusLabel(invoice.status)}`}
              accessibilityHint="Opens the invoice"
              onPress={() => router.push({ pathname: '/invoice/[invoiceId]', params: { invoiceId: invoice.id } })}
              style={({ pressed }) => [styles.invoice, i > 0 && styles.divider, pressed && styles.pressed]}
            >
              <View style={styles.methodText}>
                <Text style={styles.text}>{invoice.description}</Text>
                <Muted>
                  {dateIn(invoice.createdAt, gym.timezone)} · {money(invoice.amount, invoice.currency)}
                  {invoice.personId !== personId ? ` · for ${invoice.personName}` : invoice.payer ? ` · paid by ${invoice.payer.name}` : ''}
                </Muted>
              </View>
              <Badge label={statusLabel(invoice.status)} tone={invoiceTone[invoice.status]} />
            </Pressable>
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}

const { color, space, font } = theme;
const styles = StyleSheet.create({
  cardHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md, flexWrap: 'wrap' },
  name: { fontSize: font.size.md, fontWeight: '700', color: color.text, flexShrink: 1 },
  price: { fontSize: font.size.md, fontWeight: '600', color: color.text },
  text: { fontSize: font.size.md, color: color.text, lineHeight: 21 },
  label: { fontSize: font.size.sm, fontWeight: '600', color: color.text },
  actions: { gap: space.sm, marginTop: space.xs },
  action: {},
  changer: { gap: space.sm, marginTop: space.xs },
  method: { flexDirection: 'row', alignItems: 'center' },
  methodText: { flex: 1, gap: 2 },
  invoice: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm },
  pressed: { opacity: 0.75 },
  divider: { borderTopWidth: 1, borderTopColor: color.border },
});
