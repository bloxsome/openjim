import { useLocalSearchParams, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { View } from 'react-native';
import { AddMethodFlow } from '@/components/AddMethodFlow';
import { useHostedSetupPending } from '@/components/HostedSetupReturn';
import { SlotPicker } from '@/components/SlotPicker';
import { Button, Card, Choice, Empty, ErrorNotice, Loading, Muted, Notice, Row, Screen, SectionTitle } from '@/components/ui';
import { toApiError, unwrap, type AppointmentSlot, type AppointmentType, type MyAppointment, type PaymentMethod } from '@/lib/api';
import { BookingRequest } from '@/lib/bookingRequest';
import { methodLabel, money, whenIn } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { useAction } from '@/lib/useAction';
import { useQuery, type Query } from '@/lib/useQuery';

const priceOf = (t: AppointmentType) => (t.totalAmount === null ? 'With a membership or pack' : t.totalAmount === 0 ? 'Free' : money(t.totalAmount, t.currency));
const PLAN = 'plan';
const placeOf = ({ coachUserId, locationId, startsAt }: AppointmentSlot) => ({ coachUserId, locationId, startsAt });

/** Books an appointment, or with `moving` gives one of mine another time. */
export default function BookAppointmentScreen() {
  const params = useLocalSearchParams<{ typeId?: string; moving?: string }>();
  const { api } = useSession();
  const { orgId, mayPay } = useGym();
  const router = useRouter();
  const request = useSlotRequest();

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
  if (request.done) return <Booked appointment={request.done} moved={!!params.moving} />;
  if (!params.moving) return <BookNew types={types} methods={methods} query={query} request={request} typeId={params.typeId} />;

  const moving = mine.find((m) => m.id === params.moving);
  if (moving) return <MoveAppointment appointment={moving} types={types} request={request} />;
  return (
    <Screen>
      <ErrorNotice error={query.error} />
      {query.error ? null : <Empty title="This appointment can no longer be changed">It may have been canceled or have taken place.</Empty>}
      <Button label="My bookings" variant="secondary" onPress={() => router.navigate({ pathname: '/schedule', params: { view: 'bookings' } })} />
    </Screen>
  );
}

/** The time chosen and the sending of it, which booking and moving share. */
function useSlotRequest() {
  const { busy, error, run, clearError } = useAction();
  const [slot, setSlot] = useState<AppointmentSlot | null>(null);
  const [tick, setTick] = useState(0);
  const [done, setDone] = useState<MyAppointment | null>(null);
  const bookingRequest = useRef(new BookingRequest());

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
  return { busy, error, clearError, slot, tick, done, send, pick, bookingRequest: bookingRequest.current };
}
type SlotRequest = ReturnType<typeof useSlotRequest>;

function Booked({ appointment: done, moved }: { appointment: MyAppointment; moved: boolean }) {
  const { child } = useGym();
  const router = useRouter();
  return (
    <Screen>
      <Notice tone="success" title={moved ? 'Your new time' : `${child ? `${child.firstName} is` : 'You are'} booked`}>
        {done.type.name} with {done.coach.name}, {whenIn(done, done.location.timezone)}, {done.location.name}.
      </Notice>
      <Button label="See my bookings" onPress={() => router.navigate({ pathname: '/schedule', params: { view: 'bookings' } })} />
    </Screen>
  );
}

function MoveAppointment({ appointment: a, types, request }: { appointment: MyAppointment; types: AppointmentType[]; request: SlotRequest }) {
  const { api } = useSession();
  const { orgId } = useGym();
  const { busy, error, slot, tick, send, pick } = request;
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

/** What would pay for this type as things stand: the member's choice, else the plan that covers it, else their usual method. */
function payingWith(type: AppointmentType | undefined, methods: PaymentMethod[], picked: string | null) {
  const covered = type?.coveredBy;
  const choice = picked ?? (covered ? PLAN : (methods.find((m) => m.isDefault) ?? methods[0])?.id);
  return {
    choice,
    payable: !!type && (type.totalAmount === 0 || (choice === PLAN ? !!covered : methods.some((m) => m.id === choice))),
    charged: !!type?.totalAmount && choice !== PLAN,
  };
}

interface BookNewProps {
  types: AppointmentType[];
  methods: PaymentMethod[];
  query: Query<unknown>;
  request: SlotRequest;
  /** The type the member came for, if they chose one before. */
  typeId: string | undefined;
}

function BookNew({ types, methods, query, request, typeId: wanted }: BookNewProps) {
  const { api } = useSession();
  const { orgId, recheckDocuments } = useGym();
  const router = useRouter();
  const { busy, error, clearError, slot, tick, send, pick, bookingRequest } = request;
  const [typeId, setTypeId] = useState(wanted ?? null);
  const [pay, setPay] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  /** The member is on the payment provider's page, adding a method. */
  const awaitingProvider = useHostedSetupPending();

  const type = types.find((t) => t.id === typeId) ?? (types.length === 1 ? types[0] : undefined);
  const { choice, payable, charged } = payingWith(type, methods, pay);

  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
      <ErrorNotice error={query.error} />
      {types.length === 0 && !query.error ? <Empty title="Nothing to book online">Ask at the front desk about sessions with a coach.</Empty> : null}
      <TypeChoice
        types={types}
        type={type}
        disabled={busy !== null}
        onChoose={(id) => {
          setTypeId(id);
          setPay(null);
          pick(null);
          clearError();
        }}
      />

      {type && type.totalAmount === null && !type.coveredBy ? (
        <Notice title="You need a membership or pack for this" action={<Button label="See plans" onPress={() => router.navigate('/membership')} />}>
          {type.uncovered}
        </Notice>
      ) : type ? (
        <>
          <SlotPicker key={type.id} type={type} value={slot} onChange={pick} tick={tick} />
          {type.totalAmount !== 0 ? (
            <PayWith type={type} methods={methods} choice={choice} onChoose={setPay} adding={adding} onAdding={setAdding} disabled={busy !== null} reload={query.reload} />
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
                      requestId: bookingRequest.idFor({ typeId: type.id, ...placeOf(s) }),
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

/** Which kind of appointment: a choice where the gym offers several, and what the only one is where it does not. */
function TypeChoice({ types, type, disabled, onChoose }: { types: AppointmentType[]; type: AppointmentType | undefined; disabled: boolean; onChoose: (typeId: string) => void }) {
  if (types.length > 1) {
    return (
      <View accessibilityRole="radiogroup" accessibilityLabel="What to book" style={{ gap: 8 }}>
        {types.map((t) => (
          <Choice
            key={t.id}
            label={t.name}
            detail={[`${t.durationMinutes} min · ${priceOf(t)}`, t.description].filter(Boolean).join('\n')}
            selected={t.id === type?.id}
            disabled={disabled}
            onPress={() => onChoose(t.id)}
          />
        ))}
      </View>
    );
  }
  if (!type) return null;
  return (
    <Card>
      <Row label={type.name} value={`${type.durationMinutes} min · ${priceOf(type)}`} />
      {type.description ? <Muted>{type.description}</Muted> : null}
    </Card>
  );
}

interface PayWithProps {
  type: AppointmentType;
  methods: PaymentMethod[];
  /** The id of a method, or PLAN. */
  choice: string | undefined;
  onChoose: (choice: string) => void;
  adding: boolean;
  onAdding: (adding: boolean) => void;
  disabled: boolean;
  reload: () => Promise<void>;
}

/** What pays for an appointment that is not free: a plan that covers it, or a payment method. */
function PayWith({ type, methods, choice, onChoose, adding, onAdding, disabled, reload }: PayWithProps) {
  const { child, mayPay, family } = useGym();
  const covered = type.coveredBy;
  const price = type.totalAmount ? money(type.totalAmount, type.currency) : null;
  const use = async (m: PaymentMethod) => {
    onAdding(false);
    onChoose(m.id);
    await reload();
  };
  return (
    <>
      <SectionTitle>Pay with</SectionTitle>
      {covered || (price && methods.length > 0) ? (
        <View accessibilityRole="radiogroup" accessibilityLabel="Pay with" style={{ gap: 8 }}>
          {covered ? (
            <Choice label={covered.planName} detail={covered.usesCredit ? 'Uses one credit' : 'Included'} selected={choice === PLAN} disabled={disabled} onPress={() => onChoose(PLAN)} />
          ) : null}
          {price ? methods.map((m) => <Choice key={m.id} label={methodLabel(m)} detail={price} selected={choice === m.id} disabled={disabled} onPress={() => onChoose(m.id)} />) : null}
        </View>
      ) : null}
      {price && !mayPay && !covered ? (
        <Muted>
          {family.payer ? `${family.payer.name} pays for your family.` : 'Nobody is set up to pay for your family.'} The gym can book this for {child?.firstName}, or change who pays.
        </Muted>
      ) : null}
      {price && mayPay ? (
        <AddMethodFlow
          origin={{ screen: 'appointment', typeId: type.id }}
          adding={adding}
          onAdding={onAdding}
          label={methods.length === 0 ? 'Add payment method' : 'Use another payment method'}
          disabled={disabled}
          onSaved={(m) => void use(m)}
          onAdded={use}
        />
      ) : null}
    </>
  );
}
