import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { AddMethodFlow } from '@/components/AddMethodFlow';
import { CardHead } from '@/components/membership/CardHead';
import { MembershipCard, membershipName, type Act, type Canceling } from '@/components/membership/MembershipCard';
import { Badge, Button, Card, Empty, ErrorNotice, Loading, Muted, Notice, Row, Screen, SectionTitle } from '@/components/ui';
import { unwrap, type Ok, type PaymentMethod, type Plan, type Subscription } from '@/lib/api';
import { confirm } from '@/lib/confirm';
import { dateIn, invoiceTone, methodLabel, money, planCredits, planLimits, planTax, planTerms, statusLabel } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { clearSetupOutcome } from '@/lib/hostedSetup';
import { useSession } from '@/lib/session';
import { spoken } from '@/lib/spoken';
import { makeStyles } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { useQuery } from '@/lib/useQuery';

type Invoice = Ok<'/v1/my/orgs/{orgId}/invoices', 'get'>[number];

const live = (s: Subscription) => s.status === 'active' || s.status === 'past_due';

export default function MembershipScreen() {
  const styles = useStyles();
  const { api } = useSession();
  const { orgId, gym, child, mayPay } = useGym();
  const personId = child?.personId ?? gym.personId;
  const { busy, error, run } = useAction();
  const [done, setDone] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  /** The membership whose payment method is being changed. */
  const [changing, setChanging] = useState<string | null>(null);
  const [canceling, setCanceling] = useState<Canceling | null>(null);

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
  const current = subscriptions.filter(live);
  const past = subscriptions.filter((s) => !live(s));
  const pastDue = [...current, ...paidFor].filter((s) => s.status === 'past_due');

  const act: Act = (name, action) =>
    run(name, async () => {
      setDone(null);
      clearSetupOutcome();
      try {
        setDone(await action());
      } finally {
        await query.reload();
      }
    });

  const startChanging = (s: Subscription) => {
    setChanging(s.id);
    if (methods.length === 0) setAdding(true);
  };

  const membershipCard = (s: Subscription) => (
    <MembershipCard
      key={s.id}
      subscription={s}
      methods={methods}
      plans={plans}
      settings={settings}
      busy={busy}
      act={act}
      changing={changing === s.id}
      onChanging={(on) => (on ? startChanging(s) : setChanging(null))}
      canceling={canceling?.id === s.id ? canceling : null}
      onCanceling={setCanceling}
    />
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
          We could not collect the payment for {membershipName(s, personId)}. {mayPay ? 'Update the payment method to keep the membership.' : 'Whoever pays for it has to update the payment method.'}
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
      <PlansOnSale plans={plans} disabled={busy !== null} />

      <SectionTitle>{child ? 'Your own payment methods' : 'Payment methods'}</SectionTitle>
      {methods.length === 0 && !adding ? <Empty title="No payment method saved">Add one to buy a plan in the app.</Empty> : null}
      <SavedMethods methods={methods} busy={busy} act={act} />
      <AddMethodFlow
        origin={{ screen: 'membership' }}
        adding={adding}
        onAdding={setAdding}
        label="Add payment method"
        disabled={busy !== null}
        onSaved={() => {
          setAdding(false);
          setDone(null);
          void query.reload();
        }}
        onAdded={async (m) => {
          setAdding(false);
          clearSetupOutcome();
          setDone(`${methodLabel(m)} was saved.`);
          await query.reload();
        }}
      />

      <SectionTitle>Invoices</SectionTitle>
      <Invoices invoices={invoices} personId={personId} />
    </Screen>
  );
}

function PlansOnSale({ plans, disabled }: { plans: Plan[]; disabled: boolean }) {
  const styles = useStyles();
  const { gym, child, mayPay, family } = useGym();
  const router = useRouter();
  return (
    <>
      {mayPay ? null : (
        <Notice title={family.payer ? `${family.payer.name} pays for your family` : 'Nobody is set up to pay for your family'}>
          {gym.orgName} can sell {child?.firstName} a plan at the front desk, or change who pays.
        </Notice>
      )}
      {plans.length === 0 ? <Empty title="No plans on sale">{gym.orgName} has no plans to buy in the app right now. Ask at the front desk.</Empty> : null}
      {plans.map((plan) => (
        <Card key={plan.id}>
          <CardHead name={plan.name}>
            <Text style={styles.price}>{planTerms(plan)}</Text>
          </CardHead>
          <Muted>{planCredits(plan)}</Muted>
          {planLimits(plan) ? <Muted>{planLimits(plan)}</Muted> : null}
          {planTax(plan) ? <Muted>{planTax(plan)}</Muted> : null}
          {plan.description ? <Text style={styles.text}>{plan.description}</Text> : null}
          {mayPay ? (
            <Button label="Buy" accessibilityLabel={`Buy ${plan.name}`} disabled={disabled} onPress={() => router.push({ pathname: '/plan/[planId]', params: { planId: plan.id } })} />
          ) : null}
        </Card>
      ))}
    </>
  );
}

function SavedMethods({ methods, busy, act }: { methods: PaymentMethod[]; busy: string | null; act: Act }) {
  const styles = useStyles();
  const { api } = useSession();
  const { orgId } = useGym();
  const remove = async (method: PaymentMethod) => {
    const ok = await confirm({ title: `Remove ${methodLabel(method)}?`, confirmLabel: 'Remove', cancelLabel: 'Keep' });
    if (!ok) return;
    void act(`remove:${method.id}`, async () => {
      await unwrap(api.DELETE('/v1/my/orgs/{orgId}/payment-methods/{methodId}', { params: { path: { orgId, methodId: method.id } } }));
      return `${methodLabel(method)} was removed.`;
    });
  };
  return methods.map((m) => (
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
  ));
}

function Invoices({ invoices, personId }: { invoices: Invoice[]; personId: string }) {
  const styles = useStyles();
  const { gym } = useGym();
  const router = useRouter();
  if (invoices.length === 0) return <Empty title="No invoices yet">Each payment leaves an invoice here.</Empty>;
  return (
    <Card>
      {invoices.map((invoice, i) => {
        const issued = dateIn(invoice.createdAt, gym.timezone);
        const amount = money(invoice.amount, invoice.currency);
        const people = invoice.personId !== personId ? `for ${invoice.personName}` : invoice.payer ? `paid by ${invoice.payer.name}` : null;
        return (
          <Pressable
            key={invoice.id}
            accessibilityRole="button"
            accessibilityLabel={spoken(invoice.description, issued, amount, people, statusLabel(invoice.status))}
            accessibilityHint="Opens the invoice"
            onPress={() => router.push({ pathname: '/invoice/[invoiceId]', params: { invoiceId: invoice.id } })}
            style={({ pressed }) => [styles.invoice, i > 0 && styles.divider, pressed && styles.pressed]}
          >
            <View style={styles.methodText}>
              <Text style={styles.text}>{invoice.description}</Text>
              <Muted>{[issued, amount, people].filter(Boolean).join(' · ')}</Muted>
            </View>
            <Badge label={statusLabel(invoice.status)} tone={invoiceTone[invoice.status]} />
          </Pressable>
        );
      })}
    </Card>
  );
}

const useStyles = makeStyles(({ color, space, font }) => ({
  name: { fontSize: font.size.md, fontWeight: '700', color: color.text, flexShrink: 1 },
  price: { fontSize: font.size.md, fontWeight: '600', color: color.text },
  text: { fontSize: font.size.md, color: color.text, lineHeight: 21 },
  label: { fontSize: font.size.sm, fontWeight: '600', color: color.text },
  method: { flexDirection: 'row', alignItems: 'center' },
  methodText: { flex: 1, gap: 2 },
  invoice: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm },
  pressed: { opacity: 0.75 },
  divider: { borderTopWidth: 1, borderTopColor: color.border },
}));
