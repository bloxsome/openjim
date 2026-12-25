import { uuid } from 'expo';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { BookingLines } from '@/components/membership/BookingLines';
import { Segments } from '@/components/Segments';
import { Button, Card, Choice, Empty, ErrorNotice, Loading, Muted, Notice, Row, Screen } from '@/components/ui';
import { toApiError, unwrap, type BillingSettings, type Ok, type PaymentMethod, type Plan, type Subscription } from '@/lib/api';
import { dateIn, methodLabel, money, planCredits, planLimits, planTax, planTerms } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { changeablePlans } from '@/lib/plans';
import { useSession } from '@/lib/session';
import { theme } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { useQuery } from '@/lib/useQuery';

/** Move a membership to another plan, as the gym allows, with the exact amounts before anything happens. */
export default function ChangePlanScreen() {
  const { subscriptionId } = useLocalSearchParams<{ subscriptionId: string }>();
  const { api } = useSession();
  const { orgId, child } = useGym();
  const router = useRouter();
  const leave = () => (router.canGoBack() ? router.back() : router.navigate('/membership'));
  const query = useQuery(`change-plan:${orgId}:${subscriptionId}`, async () => {
    const params = { params: { path: { orgId } } };
    const [own, paidFor, settings, plans, methods] = await Promise.all([
      unwrap(api.GET('/v1/my/orgs/{orgId}/subscriptions', params)),
      child ? [] : unwrap(api.GET('/v1/my/orgs/{orgId}/paid-memberships', params)),
      unwrap(api.GET('/v1/my/orgs/{orgId}/billing-settings', params)),
      unwrap(api.GET('/v1/my/orgs/{orgId}/plans', params)),
      unwrap(api.GET('/v1/my/orgs/{orgId}/payment-methods', params)),
    ]);
    const sub = [...own, ...paidFor].find((s) => s.id === subscriptionId);
    return { sub, settings, methods, plans: sub ? changeablePlans(sub, settings, plans) : [] };
  });
  if (query.loading) return <Loading />;
  const { sub, settings, plans = [], methods = [] } = query.data ?? {};
  if (!sub || !settings || plans.length === 0) {
    return (
      <Screen>
        <ErrorNotice error={query.error} />
        {query.error ? null : <Empty title="This plan cannot be changed here">Ask at the front desk.</Empty>}
        <Button label="Back to membership" variant="secondary" onPress={leave} />
      </Screen>
    );
  }
  return <ChangePlanForm sub={sub} settings={settings} plans={plans} methods={methods} onDone={leave} />;
}

type Quote = Ok<'/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/plan-switch-preview', 'get'>;

const timings = [
  { id: 'renewal' as const, name: 'When it renews' },
  { id: 'now' as const, name: 'Now' },
];

function ChangePlanForm({ sub, settings, plans, methods, onDone }: { sub: Subscription; settings: BillingSettings; plans: Plan[]; methods: PaymentMethod[]; onDone: () => void }) {
  const { api } = useSession();
  const { orgId, gym } = useGym();
  const { busy, error, run, clearError } = useAction();
  const [planId, setPlanId] = useState(plans[0]!.id);
  const [timing, setTiming] = useState<'now' | 'renewal'>('renewal');
  const [picked, setPicked] = useState(sub.paymentMethodId);
  /** Kept for the same choice until a definite answer: sending again after a lost one must not charge twice. */
  const request = useRef<{ what: string; id: string }>(undefined);
  const plan = plans.find((p) => p.id === planId)!;
  const path = { orgId, subscriptionId: sub.id };
  const preview = useQuery(`change-plan-preview:${sub.id}:${planId}:${timing}`, () =>
    unwrap(api.GET('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/plan-switch-preview', { params: { path, query: { planId, timing } } })),
  );
  const quote = preview.error ? undefined : preview.data;
  const pays = quote?.timing === 'now' && quote.amount > 0;
  const method = methods.find((m) => m.id === picked) ?? methods.find((m) => m.isDefault) ?? methods[0];
  const bookings = quote?.bookings ?? [];
  const one = bookings.length === 1;
  const amount = (n: number) => money(n, sub.currency);

  const send = () =>
    run('change', async () => {
      if (!quote) return;
      const what = [planId, timing, pays && method?.id, quote.amount, quote.credits].join('/');
      if (request.current?.what !== what) request.current = { what, id: uuid.v4() };
      try {
        await unwrap(
          api.POST('/v1/my/orgs/{orgId}/subscriptions/{subscriptionId}/plan-switch', {
            params: { path },
            body: {
              requestId: request.current.id,
              planId,
              timing,
              expectedAmount: quote.amount,
              expectedCredits: quote.credits,
              ...(pays && method ? { payment: { type: 'method' as const, paymentMethodId: method.id } } : {}),
            },
          }),
        );
      } catch (err) {
        const { status } = toApiError(err);
        // With a lost answer it may have changed already, and only the same request can tell.
        if (status > 0 && status < 500) {
          request.current = undefined;
          void preview.reload();
        }
        throw err;
      }
      onDone();
    });

  return (
    <Screen>
      <Text accessibilityRole="header" style={styles.title}>
        {sub.personId === gym.personId ? sub.planName : `${sub.personName}: ${sub.planName}`}
      </Text>
      <Text style={styles.label}>Change to</Text>
      <View accessibilityRole="radiogroup" style={styles.choices}>
        {plans.map((p) => (
          <Choice
            key={p.id}
            label={p.name}
            detail={[planTerms(p), planCredits(p), planLimits(p), planTax(p)].filter(Boolean).join(' · ')}
            selected={p.id === planId}
            disabled={busy !== null}
            onPress={() => {
              setPlanId(p.id);
              clearError();
            }}
          />
        ))}
      </View>
      {settings.memberPlanChanges === 'now' ? (
        <Segments
          label="When"
          options={timings}
          value={timing}
          onChange={(next) => {
            setTiming(next);
            clearError();
          }}
        />
      ) : null}
      <ErrorNotice error={preview.error} />
      {quote ? <QuoteCard quote={quote} sub={sub} /> : null}
      {bookings.length > 0 ? (
        <Card>
          <Text style={styles.label}>
            {plan.name} does not pay for {one ? 'this booking' : 'these bookings'}. Cancel {one ? 'it' : 'them'} first, or change the plan when it renews.
          </Text>
          <BookingLines bookings={bookings} />
        </Card>
      ) : null}
      {pays && bookings.length === 0 ? (
        <>
          <Text style={styles.label}>Pay with</Text>
          {methods.length === 0 ? <Muted>Save a payment method in the Membership tab first to change now. You can also change the plan when it renews.</Muted> : null}
          <View accessibilityRole="radiogroup" style={styles.choices}>
            {methods.map((m) => (
              <Choice key={m.id} label={methodLabel(m)} detail={m.isDefault ? 'Default' : undefined} selected={m.id === method?.id} disabled={busy !== null} onPress={() => setPicked(m.id)} />
            ))}
          </View>
        </>
      ) : null}
      {error?.status === 402 ? (
        <Notice tone="danger" title="Payment failed">
          {error.message}. The plan has not changed. Try another payment method.
        </Notice>
      ) : (
        <ErrorNotice error={error} />
      )}
      <Button
        label={pays ? `Change plan and pay ${amount(quote.amount)}` : 'Change plan'}
        busyLabel="Changing…"
        busy={busy === 'change'}
        disabled={!quote || bookings.length > 0 || (pays && !method)}
        onPress={() => void send()}
      />
      {timing === 'renewal' ? <Muted>You can withdraw the change until then.</Muted> : null}
    </Screen>
  );
}

/** The exact amounts of a change, and what it does to credits and the renewal. */
function QuoteCard({ quote, sub }: { quote: Quote; sub: Subscription }) {
  const amount = (n: number) => money(n, sub.currency);
  return (
    <Card>
      {quote.lines.map((line) => (
        <Row key={line.description} label={line.description} value={amount(line.amount)} />
      ))}
      <Row label={quote.timing === 'now' ? 'To pay now' : `To pay on ${dateIn(quote.startsAt, quote.timezone)}`} value={amount(quote.amount)} />
      {quote.taxAmount > 0 ? <Muted>Includes {amount(quote.taxAmount)} tax.</Muted> : null}
      <Muted>
        {quote.timing === 'now'
          ? quote.credits === null
            ? 'After the change you can book without a limit.'
            : `${quote.credits} ${quote.credits === 1 ? 'credit is' : 'credits are'} left after the change. What was used in this period counts.`
          : `${sub.creditsRemaining ? 'Credits that are left can be used until then. ' : ''}${quote.credits === null ? 'From then on you can book without a limit.' : `From then on it comes with ${quote.credits} ${quote.credits === 1 ? 'credit' : 'credits'} a period.`}`}
      </Muted>
      <Muted>
        Renews on {dateIn(quote.periodEnd, quote.timezone)} for {amount(quote.renewalAmount)}.
      </Muted>
    </Card>
  );
}

const { color, space, font } = theme;
const styles = StyleSheet.create({
  title: { fontSize: font.size.lg, fontWeight: '700', color: color.text },
  label: { fontSize: font.size.sm, fontWeight: '600', color: color.text },
  choices: { gap: space.sm },
});
