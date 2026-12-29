import { uuid } from 'expo';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { AddMethodFlow } from '@/components/AddMethodFlow';
import { useHostedSetupPending } from '@/components/HostedSetupReturn';
import { DateField } from '@/components/DateField';
import { Button, Card, Choice, Empty, ErrorNotice, Loading, Muted, Notice, Screen } from '@/components/ui';
import { isOver, toApiError, unwrap, type Ok, type PaymentMethod, type Plan } from '@/lib/api';
import { dateIn, dayIn, methodLabel, money, planCredits, planLimits, planTax, planTerms, shiftDay } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { makeStyles } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { useQuery, type Query } from '@/lib/useQuery';

type Purchase = Ok<'/v1/my/orgs/{orgId}/subscriptions', 'post'>;
type FirstCharge = Ok<'/v1/my/orgs/{orgId}/plans/{planId}/first-charge', 'get'>;

export default function BuyPlanScreen() {
  const styles = useStyles();
  const { planId } = useLocalSearchParams<{ planId: string }>();
  const { api } = useSession();
  const { orgId, child } = useGym();
  const { busy, error, run, clearError } = useAction();
  const [picked, setPicked] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [purchase, setPurchase] = useState<Purchase>();
  /** Kept until a definite answer: paying again after a lost one must not buy the plan twice. */
  const requestId = useRef<string>(undefined);
  /** The member is on the payment provider's page, adding a method. */
  const awaitingProvider = useHostedSetupPending();

  const query = useQuery(`buy:${orgId}:${planId}`, async () => {
    const params = { params: { path: { orgId } } };
    const [plans, methods] = await Promise.all([
      unwrap(api.GET('/v1/my/orgs/{orgId}/plans', params)),
      unwrap(api.GET('/v1/my/orgs/{orgId}/payment-methods', params)),
    ]);
    return { plan: plans.find((p) => p.id === planId) ?? null, methods };
  });

  const recurring = query.data?.plan?.kind === 'recurring';
  const { first, start, startsOn, setStartsOn, today } = useFirstCharge(planId, recurring);

  if (query.loading) return <Loading />;
  const plan = query.data?.plan;
  const methods = query.data?.methods ?? [];
  if (!plan) return <PlanGone query={query} />;
  if (purchase) return <Purchased purchase={purchase} />;

  const selected = methods.find((m) => m.id === picked) ?? methods.find((m) => m.isDefault) ?? methods[0];
  const price = first.data && money(first.data.amount, plan.currency);
  const use = async (m: PaymentMethod) => {
    setAdding(false);
    setPicked(m.id);
    clearError();
    await query.reload();
  };

  const buy = () => {
    if (!selected) return;
    void run('buy', async () => {
      requestId.current ??= uuid.v4();
      try {
        setPurchase(
          await unwrap(
            api.POST('/v1/my/orgs/{orgId}/subscriptions', {
              params: { path: { orgId } },
              body: { requestId: requestId.current, planId: plan.id, payment: { type: 'method', paymentMethodId: selected.id }, ...start },
            }),
          ),
        );
      } catch (err) {
        if (isOver(toApiError(err))) requestId.current = undefined;
        throw err;
      }
    });
  };

  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
      <PlanSummary plan={plan} />

      <ErrorNotice error={query.error} />
      {recurring && today ? <DateField label="First day" value={startsOn ?? today} today={today} min={today} max={shiftDay(today, 365)} onChange={setStartsOn} /> : null}
      <ErrorNotice error={first.error} />
      <Text accessibilityRole="header" style={styles.section}>
        {child ? `Pay for ${child.firstName} with` : 'Pay with'}
      </Text>
      {methods.length === 0 && !adding ? <Muted>You have no saved payment method yet. Add one to continue.</Muted> : null}
      <View accessibilityRole="radiogroup" style={styles.methods}>
        {methods.map((m) => (
          <Choice
            key={m.id}
            label={methodLabel(m)}
            detail={m.isDefault ? 'Default' : undefined}
            selected={selected?.id === m.id}
            disabled={busy !== null}
            onPress={() => {
              setPicked(m.id);
              clearError();
            }}
          />
        ))}
      </View>
      <AddMethodFlow
        origin={{ screen: 'plan', planId: plan.id }}
        adding={adding}
        onAdding={setAdding}
        label={methods.length === 0 ? 'Add payment method' : 'Use another payment method'}
        disabled={busy !== null}
        onSaved={(m) => void use(m)}
        onAdded={use}
      />

      {error?.status === 402 ? (
        <Notice tone="danger" title="Payment failed">
          {error.message}. You have not been charged. Try another payment method.
        </Notice>
      ) : (
        <ErrorNotice error={error} />
      )}
      <Button label={price ? `Pay ${price}` : 'Pay'} busyLabel="Paying…" busy={busy === 'buy'} disabled={!price || !selected || adding || awaitingProvider} onPress={buy} />
      <ChargeNote charge={first.data} currency={plan.currency} />
    </Screen>
  );
}

/** In place of a plan that could not be loaded, or is no longer sold. */
function PlanGone({ query }: { query: Query<unknown> }) {
  const router = useRouter();
  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
      <ErrorNotice error={query.error} />
      {query.error ? null : <Empty title="This plan is no longer on sale">See what the gym offers now.</Empty>}
      <Button label="Back to plans" variant="secondary" onPress={() => (router.canGoBack() ? router.back() : router.navigate('/membership'))} />
    </Screen>
  );
}

/** What the first payment comes to, which for a recurring plan depends on the first day the member chooses. */
function useFirstCharge(planId: string, recurring: boolean) {
  const { api } = useSession();
  const { orgId } = useGym();
  const [startsOn, setStartsOn] = useState<string>();
  const start = recurring && startsOn ? { startsOn } : {};
  const first = useQuery(`first-charge:${orgId}:${planId}:${start.startsOn ?? ''}`, () =>
    unwrap(api.GET('/v1/my/orgs/{orgId}/plans/{planId}/first-charge', { params: { path: { orgId, planId }, query: start } })),
  );
  /** The zone of the gym, known from the first answer on. */
  const zone = useRef<string>(undefined);
  zone.current ??= first.data?.timezone;
  return { first, start, startsOn, setStartsOn, today: zone.current && dayIn(new Date(), zone.current) };
}

function PlanSummary({ plan }: { plan: Plan }) {
  const styles = useStyles();
  return (
    <Card>
      <View style={styles.head}>
        <Text accessibilityRole="header" style={styles.name}>
          {plan.name}
        </Text>
        <Text style={styles.price}>{planTerms(plan)}</Text>
      </View>
      <Muted>{planCredits(plan)}</Muted>
      {planLimits(plan) ? <Muted>{planLimits(plan)}</Muted> : null}
      {planTax(plan) ? <Muted>{planTax(plan)}</Muted> : null}
      {plan.description ? <Text style={styles.text}>{plan.description}</Text> : null}
    </Card>
  );
}

/** What is charged now and what follows from it. */
function ChargeNote({ charge, currency }: { charge: FirstCharge | undefined; currency: string }) {
  if (!charge) return <Muted>Working out what you pay…</Muted>;
  const price = money(charge.amount, currency);
  if (!charge.renewalAmount) return <Muted>{`One payment of ${price}. Nothing renews automatically.`}</Muted>;
  const shorter = charge.days != null && charge.days < charge.ofDays!;
  return (
    <Muted>
      {`You pay ${price} now${shorter ? `, for ${charge.days} days` : ''}. From ${dateIn(charge.periodEnd!, charge.timezone)} on it renews for ${money(charge.renewalAmount, currency)} until you cancel. You can cancel any time from the Membership tab.`}
    </Muted>
  );
}

/** In place of the form once the plan is bought. */
function Purchased({ purchase: { subscription, invoice } }: { purchase: Purchase }) {
  const styles = useStyles();
  const router = useRouter();
  const paid = invoice.status === 'paid';
  return (
    <Screen>
      <Notice tone="success" title={paid ? 'Payment received' : 'Payment is being processed'}>
        {paid
          ? `You bought ${subscription.planName} for ${money(invoice.amount, invoice.currency)}.`
          : `Your ${subscription.planName} is set up. The payment of ${money(invoice.amount, invoice.currency)} can take a few days to settle.`}
      </Notice>
      <Card>
        <Text style={styles.name}>{subscription.planName}</Text>
        <Muted>
          {subscription.creditsRemaining === null ? 'Unlimited classes' : `${subscription.creditsRemaining} class credits`}
          {new Date(subscription.startedAt) > new Date() ? ` · starts ${dateIn(subscription.startedAt, subscription.timezone)}` : ''}
          {subscription.currentPeriodEnd ? ` · ${subscription.kind === 'recurring' ? 'renews' : 'expires'} ${dateIn(subscription.currentPeriodEnd, subscription.timezone)}` : ''}
        </Muted>
      </Card>
      <Button label="Book a class" onPress={() => router.navigate('/schedule')} />
      <Button label="Back to membership" variant="secondary" onPress={() => router.navigate('/membership')} />
    </Screen>
  );
}

const useStyles = makeStyles(({ color, space, type, font }) => ({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md, flexWrap: 'wrap' },
  name: { ...type.heading, color: color.text, flexShrink: 1 },
  price: { fontSize: font.size.md, fontWeight: '600', color: color.text },
  text: { fontSize: font.size.md, color: color.text, lineHeight: 21 },
  section: { fontSize: font.size.md, fontWeight: '700', color: color.text, marginTop: space.sm },
  methods: { gap: space.sm },
}));
