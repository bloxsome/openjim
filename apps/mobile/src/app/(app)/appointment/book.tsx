import { useLocalSearchParams, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { View } from 'react-native';
import { AddPaymentMethod } from '@/components/AddPaymentMethod';
import { HostedSetupReturn, useHostedSetupPending } from '@/components/HostedSetupReturn';
import { SlotPicker } from '@/components/SlotPicker';
import { Button, Card, Choice, Empty, ErrorNotice, Loading, Muted, Notice, Row, Screen, SectionTitle } from '@/components/ui';
import { toApiError, unwrap, type AppointmentSlot, type AppointmentType, type MyAppointment } from '@/lib/api';
import { BookingRequest } from '@/lib/bookingRequest';
import { methodLabel, money, whenIn } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { clearSetupOutcome } from '@/lib/hostedSetup';
import { useSession } from '@/lib/session';
import { useAction } from '@/lib/useAction';
import { useQuery } from '@/lib/useQuery';

const priceOf = (t: AppointmentType) => (t.totalAmount === null ? 'With a membership or pack' : t.totalAmount === 0 ? 'Free' : money(t.totalAmount, t.currency));
const PLAN = 'plan';

/** Books an appointment, or with `moving` gives one of mine another time. */
export default function BookAppointmentScreen() {
  const params = useLocalSearchParams<{ typeId?: string; moving?: string }>();
  const { api } = useSession();
  const { orgId, child, mayPay, family, recheckDocuments } = useGym();
  const router = useRouter();
  const { busy, error, run, clearError } = useAction();
  const [typeId, setTypeId] = useState(params.typeId ?? null);
  const [slot, setSlot] = useState<AppointmentSlot | null>(null);
  const [tick, setTick] = useState(0);
  const [pay, setPay] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [done, setDone] = useState<MyAppointment | null>(null);
  const bookingRequest = useRef(new BookingRequest());
  /** The member is on the payment provider's page, adding a method. */
  const awaitingProvider = useHostedSetupPending();

  const query = useQuery(`book-appointment:${orgId}`, async () => {
    const path = { params: { path: { orgId } } };
    const [types, methods, mine] = await Promise.all([
      unwrap(api.GET('/v1/my/orgs/{orgId}/appointment-types', path)),
      mayPay ? unwrap(api.GET('/v1/my/orgs/{orgId}/payment-methods', path)) : [],
      params.moving ? unwrap(api.GET('/v1/my/orgs/{orgId}/appointments', path)) : [],
    ]);
    return { types, methods, mine };
  });

  if (query.loading) return <Loading />;
  const { types = [], methods = [], mine = [] } = query.data ?? {};
  const leave = () => router.navigate({ pathname: '/schedule', params: { view: 'bookings' } });

  if (done) {
    return (
      <Screen>
        <Notice tone="success" title={params.moving ? 'Your new time' : `${child ? `${child.firstName} is` : 'You are'} booked`}>
          {done.type.name} with {done.coach.name}, {whenIn(done, done.location.timezone)}, {done.location.name}.
        </Notice>
        <Button label="See my bookings" onPress={leave} />
      </Screen>
    );
  }

  const send = (name: string, request: (slot: AppointmentSlot) => Promise<MyAppointment>) => {
    if (!slot) return;
    void run(name, async () => {
      try {
        setDone(await request(slot));
      } catch (err) {
        // Refused: the times may have changed. Without a clear answer the choice stays, to be sent again as it was.
        const { status } = toApiError(err);
        bookingRequest.current.answered(status);
        if (status > 0 && status < 500) {
          setSlot(null);
          setTick((n) => n + 1);
        }
        throw err;
      }
    });
  };
  const pick = (next: AppointmentSlot | null) => {
    setSlot(next);
    if (next) clearError();
  };
  const placeOf = ({ coachUserId, locationId, startsAt }: AppointmentSlot) => ({ coachUserId, locationId, startsAt });

  if (params.moving) {
    const a = mine.find((m) => m.id === params.moving);
    if (!a) {
      return (
        <Screen>
          <ErrorNotice error={query.error} />
          {query.error ? null : <Empty title="This appointment can no longer be changed">It may have been canceled or have taken place.</Empty>}
          <Button label="My bookings" variant="secondary" onPress={leave} />
        </Screen>
      );
    }
    // A type the gym no longer offers can still be moved, with the same coach.
    const type = types.find((t) => t.id === a.type.id) ?? { id: a.type.id, coaches: [a.coach], locations: [a.location], bookingHorizonDays: 28, capacity: 1 };
    return (
      <Screen>
        <Card>
          <Row label={a.type.name} value={whenIn(a, a.location.timezone)} />
          <Muted>What paid for it stays with it.</Muted>
        </Card>
        <SlotPicker type={type} moving={a.id} coachUserId={type.coaches.some((c) => c.userId === a.coach.userId) ? a.coach.userId : undefined} value={slot} onChange={pick} tick={tick} />
        <ErrorNotice error={error} />
        <Button
          label="Change to this time"
          busyLabel="Changing…"
          busy={busy === 'move'}
          disabled={!slot || busy !== null}
          onPress={() =>
            send('move', (s) => unwrap(api.POST('/v1/my/orgs/{orgId}/appointments/{bookingId}/reschedule', { params: { path: { orgId, bookingId: a.id } }, body: placeOf(s) })))
          }
        />
      </Screen>
    );
  }

  const type = types.find((t) => t.id === typeId) ?? (types.length === 1 ? types[0] : undefined);
  const covered = type?.coveredBy;
  const priced = !!type?.totalAmount;
  const choice = pay ?? (covered ? PLAN : (methods.find((m) => m.isDefault) ?? methods[0])?.id);
  const payable = !!type && (type.totalAmount === 0 || (choice === PLAN ? !!covered : methods.some((m) => m.id === choice)));
  const charged = priced && choice !== PLAN;

  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
      <ErrorNotice error={query.error} />
      {types.length === 0 && !query.error ? <Empty title="Nothing to book online">Ask at the front desk about sessions with a coach.</Empty> : null}
      {types.length > 1 ? (
        <View accessibilityRole="radiogroup" accessibilityLabel="What to book" style={{ gap: 8 }}>
          {types.map((t) => (
            <Choice
              key={t.id}
              label={t.name}
              detail={[`${t.durationMinutes} min · ${priceOf(t)}`, t.description].filter(Boolean).join('\n')}
              selected={t.id === type?.id}
              disabled={busy !== null}
              onPress={() => {
                setTypeId(t.id);
                setPay(null);
                pick(null);
                clearError();
              }}
            />
          ))}
        </View>
      ) : null}
      {type && types.length === 1 ? (
        <Card>
          <Row label={type.name} value={`${type.durationMinutes} min · ${priceOf(type)}`} />
          {type.description ? <Muted>{type.description}</Muted> : null}
        </Card>
      ) : null}

      {type && type.totalAmount === null && !covered ? (
        <Notice title="You need a membership or pack for this" action={<Button label="See plans" onPress={() => router.navigate('/membership')} />}>
          {type.uncovered}
        </Notice>
      ) : type ? (
        <>
          <SlotPicker key={type.id} type={type} value={slot} onChange={pick} tick={tick} />
          {type.totalAmount !== 0 ? (
            <>
              <SectionTitle>Pay with</SectionTitle>
              {covered || (priced && methods.length > 0) ? (
                <View accessibilityRole="radiogroup" accessibilityLabel="Pay with" style={{ gap: 8 }}>
                  {covered ? (
                    <Choice label={covered.planName} detail={covered.usesCredit ? 'Uses one credit' : 'Included'} selected={choice === PLAN} disabled={busy !== null} onPress={() => setPay(PLAN)} />
                  ) : null}
                  {priced
                    ? methods.map((m) => (
                        <Choice key={m.id} label={methodLabel(m)} detail={money(type.totalAmount!, type.currency)} selected={choice === m.id} disabled={busy !== null} onPress={() => setPay(m.id)} />
                      ))
                    : null}
                </View>
              ) : null}
              {priced && !mayPay && !covered ? (
                <Muted>
                  {family.payer ? `${family.payer.name} pays for your family.` : 'Nobody is set up to pay for your family.'} The gym can book this for {child?.firstName}, or change who pays.
                </Muted>
              ) : null}
              {priced && mayPay ? (
                <>
                  <HostedSetupReturn
                    onSaved={(m) => {
                      setAdding(false);
                      setPay(m.id);
                      void query.reload();
                    }}
                  />
                  {awaitingProvider ? null : adding ? (
                    <AddPaymentMethod
                      origin={{ screen: 'appointment', typeId: type.id }}
                      onCancel={() => setAdding(false)}
                      onAdded={async (m) => {
                        setAdding(false);
                        setPay(m.id);
                        await query.reload();
                      }}
                    />
                  ) : (
                    <Button
                      label={methods.length === 0 ? 'Add payment method' : 'Use another payment method'}
                      variant="secondary"
                      disabled={busy !== null}
                      onPress={() => {
                        clearSetupOutcome();
                        setAdding(true);
                      }}
                    />
                  )}
                </>
              ) : null}
            </>
          ) : null}
          <ErrorNotice error={error} action={error?.code === 'waiver_required' ? <Button label="Sign the waiver" onPress={() => void recheckDocuments()} /> : undefined} />
          <Button
            label={charged ? `Book and pay ${money(type.totalAmount!, type.currency)}` : 'Book'}
            busyLabel="Booking…"
            busy={busy === 'book'}
            disabled={!slot || !payable || adding || awaitingProvider || busy !== null}
            onPress={() =>
              send('book', (s) =>
                unwrap(
                  api.POST('/v1/my/orgs/{orgId}/appointments', {
                    params: { path: { orgId } },
                    body: {
                      requestId: bookingRequest.current.idFor({ typeId: type.id, ...placeOf(s) }),
                      typeId: type.id,
                      ...placeOf(s),
                      ...(type.totalAmount === 0 ? {} : { payment: choice === PLAN ? { type: 'plan' } : { type: 'method', paymentMethodId: choice! } }),
                    },
                  }),
                ),
              )
            }
          />
          <Muted>{type.terms}</Muted>
        </>
      ) : null}
    </Screen>
  );
}
