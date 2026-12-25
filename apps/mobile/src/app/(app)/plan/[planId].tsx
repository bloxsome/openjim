import { uuid } from 'expo';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { AddPaymentMethod } from '@/components/AddPaymentMethod';
import { HostedSetupReturn, useHostedSetupPending } from '@/components/HostedSetupReturn';
import { DateField } from '@/components/DateField';
import { Button, Card, Choice, Empty, ErrorNotice, Loading, Muted, Notice, Screen } from '@/components/ui';
import { toApiError, unwrap, type Ok } from '@/lib/api';
import { dateIn, dayIn, methodLabel, money, planCredits, planLimits, planTax, planTerms, shiftDay } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { clearSetupOutcome } from '@/lib/hostedSetup';
import { useSession } from '@/lib/session';
import { theme } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { useQuery } from '@/lib/useQuery';

type Purchase = Ok<'/v1/my/orgs/{orgId}/subscriptions', 'post'>;

export default function BuyPlanScreen() {
  const { planId } = useLocalSearchParams<{ planId: string }>();
  const { api } = useSession();
  const { orgId, child } = useGym();
  const router = useRouter();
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
  const [startsOn, setStartsOn] = useState<string>();
  const start = recurring && startsOn ? { startsOn } : {};
  const first = useQuery(`first-charge:${orgId}:${planId}:${start.startsOn ?? ''}`, () =>
    unwrap(api.GET('/v1/my/orgs/{orgId}/plans/{planId}/first-charge', { params: { path: { orgId, planId }, query: start } })),
  );
  /** The zone of the gym, known from the first answer on. */
  const zone = useRef<string>(undefined);
  zone.current ??= first.data?.timezone;

  if (query.loading) return <Loading />;
  const plan = query.data?.plan;
  const methods = query.data?.methods ?? [];
  const leave = () => (router.canGoBack() ? router.back() : router.navigate('/membership'));

  if (!plan) {
    return (
      <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
        <ErrorNotice error={query.error} />
        {query.error ? null : <Empty title="This plan is no longer on sale">See what the gym offers now.</Empty>}
        <Button label="Back to plans" variant="secondary" onPress={leave} />
      </Screen>
    );
  }

  if (purchase) {
    const { subscription, invoice } = purchase;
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

  const selected = methods.find((m) => m.id === picked) ?? methods.find((m) => m.isDefault) ?? methods[0];
  const price = first.data && money(first.data.amount, plan.currency);
  const renewal = first.data?.renewalAmount ? money(first.data.renewalAmount, plan.currency) : null;
  const shorter = first.data?.days != null && first.data.days < first.data.ofDays!;
  const today = zone.current && dayIn(new Date(), zone.current);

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
        const { status } = toApiError(err);
        if (status > 0 && status < 500) requestId.current = undefined;
        throw err;
      }
    });
  };

  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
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
      <HostedSetupReturn
        onSaved={(m) => {
          setAdding(false);
          setPicked(m.id);
          clearError();
          void query.reload();
        }}
      />
      {awaitingProvider ? null : adding ? (
        <AddPaymentMethod
          origin={{ screen: 'plan', planId: plan.id }}
          onCancel={() => setAdding(false)}
          onAdded={async (m) => {
            setAdding(false);
            setPicked(m.id);
            clearError();
            await query.reload();
          }}
        />
      ) : (
        <Button label={methods.length === 0 ? 'Add payment method' : 'Use another payment method'} variant="secondary" disabled={busy !== null}
          onPress={() => {
            clearSetupOutcome();
            setAdding(true);
          }}
        />
      )}

      {error?.status === 402 ? (
        <Notice tone="danger" title="Payment failed">
          {error.message}. You have not been charged. Try another payment method.
        </Notice>
      ) : (
        <ErrorNotice error={error} />
      )}
      <Button label={price ? `Pay ${price}` : 'Pay'} busyLabel="Paying…" busy={busy === 'buy'} disabled={!price || !selected || adding || awaitingProvider} onPress={buy} />
      <Muted>
        {!first.data || !price
          ? 'Working out what you pay…'
          : renewal
            ? `You pay ${price} now${shorter ? `, for ${first.data.days} days` : ''}. From ${dateIn(first.data.periodEnd!, first.data.timezone)} on it renews for ${renewal} until you cancel. You can cancel any time from the Membership tab.`
            : `One payment of ${price}. Nothing renews automatically.`}
      </Muted>
    </Screen>
  );
}

const { color, space, font } = theme;
const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md, flexWrap: 'wrap' },
  name: { ...theme.type.heading, color: color.text, flexShrink: 1 },
  price: { fontSize: font.size.md, fontWeight: '600', color: color.text },
  text: { fontSize: font.size.md, color: color.text, lineHeight: 21 },
  section: { fontSize: font.size.md, fontWeight: '700', color: color.text, marginTop: space.sm },
  methods: { gap: space.sm },
});
