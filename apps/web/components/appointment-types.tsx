'use client';

import { useEffect, useState } from 'react';
import { api, failure, type AppointmentType, type Coach, type Location, type TaxRate } from '@/lib/api';
import { formatMoney, minorToInput, moneyHint, parseMoney, taxLabel, text, wholeNumber } from '@/lib/format';
import { useLoad, type Loaded } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, Checkbox, CopyLine, EmptyState, ErrorNote, Field, Form, Loading, Modal, Select, Textarea } from '@/app/ui';
import { oneOf } from './choice';

const price = (type: AppointmentType) =>
  type.totalAmount === null ? 'Membership or pack only' : type.totalAmount === 0 ? 'Free' : formatMoney(type.totalAmount, type.currency);

const names = (ids: string[] | null, all: string, of: Array<{ id: string; name: string }>) =>
  ids ? ids.map((id) => of.find((x) => x.id === id)?.name).filter(Boolean).join(', ') : all;

export function AppointmentTypesCard({ types, coaches, locations }: { types: Loaded<AppointmentType[]>; coaches: Coach[]; locations: Location[] }) {
  const { orgId, org, can } = useStaff();
  const manage = can('schedule.manage');
  const [dialog, setDialog] = useState<'new' | AppointmentType>();
  const [origin, setOrigin] = useState('');
  useEffect(() => setOrigin(window.location.origin), []);
  const list = types.data ?? [];
  const waiting = coaches.filter((c) => c.active && !c.hasHours);

  return (
    <div className="space-y-6">
      <Card title="Appointment types" actions={manage && <Button small onClick={() => setDialog('new')}>New type</Button>}>
        <ErrorNote>{types.error}</ErrorNote>
        {!types.data && !types.error && <Loading />}
        {types.data?.length === 0 && (
          <EmptyState title="No appointment types yet">A type says how long a session is, what it costs and who gives it, such as “Personal training, 60 minutes”.</EmptyState>
        )}
        {list.length > 0 && (
          <ul aria-label="Appointment types" className="divide-y divide-border">
            {list.map((type) => (
              <li key={type.id} className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm">
                <div className="min-w-0">
                  <p>
                    <span className="font-medium">{type.name}</span> {type.public && type.active && <Badge tone="info">On the booking link</Badge>} {!type.active && <Badge>Not offered</Badge>}
                  </p>
                  <p>
                    {type.durationMinutes} min · {price(type)}
                    {type.capacity > 1 && ` · up to ${type.capacity} people`}
                  </p>
                  <p className="text-muted">
                    {names(type.coachUserIds, 'Every coach', coaches.map((c) => ({ id: c.userId, name: c.name })))}
                    {locations.length > 1 && ` · ${names(type.locationIds, 'Every location', locations)}`}
                  </p>
                </div>
                {manage && (
                  <span className="flex flex-wrap gap-2">
                    <Button small variant="secondary" onClick={() => setDialog(type)}>
                      Edit
                    </Button>
                    <ActionButton
                      onAction={async () => {
                        const result = await api.PATCH('/v1/orgs/{orgId}/appointment-types/{typeId}', { params: { path: { orgId, typeId: type.id } }, body: { active: !type.active } });
                        const message = failure(result, 'Could not change this type');
                        if (message) return message;
                        types.reload();
                      }}
                    >
                      {type.active ? 'Stop offering' : 'Offer again'}
                    </ActionButton>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {waiting.length > 0 && list.length > 0 && (
          <p className="mt-4 text-sm text-amber-900">
            Members cannot book {waiting.map((c) => c.name).join(', ')} until {waiting.length === 1 ? 'they have' : 'each has'} given weekly hours. Staff can.
          </p>
        )}
      </Card>
      {list.some((t) => t.public && t.active) && (
        <Card title="Booking link">
          <p className="mb-3 text-sm text-muted">Anyone with this link can book the types marked for it, without an account. New people appear under People as leads.</p>
          <CopyLine value={`${origin}/book/${org.slug}`} testId="booking-link" copyLabel="Copy link" />
        </Card>
      )}
      {dialog && (
        <Modal wide title={dialog === 'new' ? 'New appointment type' : `Edit ${dialog.name}`} onClose={() => setDialog(undefined)}>
          <TypeForm
            type={dialog === 'new' ? undefined : dialog}
            coaches={coaches}
            locations={locations}
            onCancel={() => setDialog(undefined)}
            onDone={() => {
              setDialog(undefined);
              types.reload();
            }}
          />
        </Modal>
      )}
    </div>
  );
}

const TIME_CHOICES = [0, 60, 120, 240, 720, 1440, 2880, 10_080];

function timeLabel(minutes: number): string {
  const [n, unit] = minutes % 1440 === 0 ? [minutes / 1440, 'day'] : minutes % 60 === 0 ? [minutes / 60, 'hour'] : [minutes, 'minute'];
  return `${n} ${unit}${n === 1 ? '' : 's'} before`;
}

function TimeBefore({ label, name, value, none, hint }: { label: string; name: string; value: number; none: string; hint?: string }) {
  const choices = [...new Set([...TIME_CHOICES, value])].sort((a, b) => a - b);
  return (
    <Select label={label} name={name} defaultValue={value} hint={hint}>
      {choices.map((m) => (
        <option key={m} value={m}>
          {m === 0 ? none : timeLabel(m)}
        </option>
      ))}
    </Select>
  );
}

function Chosen({ legend, name, choices, initial, all, some }: { legend: string; name: string; choices: Array<{ id: string; name: string }>; initial: string[] | null; all: string; some: string }) {
  const [limited, setLimited] = useState(initial !== null);
  return (
    <div className="space-y-2">
      <Select label={legend} name={`${name}Limited`} value={limited ? 'some' : 'all'} onChange={(event) => setLimited(event.target.value === 'some')}>
        <option value="all">{all}</option>
        <option value="some">{some}</option>
      </Select>
      {limited && (
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {choices.map((c) => (
            <Checkbox key={c.id} name={name} value={c.id} label={c.name} defaultChecked={initial?.includes(c.id)} />
          ))}
        </div>
      )}
    </div>
  );
}

const chosen = (form: FormData, name: string) => (form.get(`${name}Limited`) === 'some' ? form.getAll(name).map(String) : null);

/** What a new type starts with. */
const NEW_TYPE = {
  description: null,
  durationMinutes: 60,
  capacity: 1,
  startEveryMinutes: 30,
  taxRateId: null,
  coachUserIds: null,
  locationIds: null,
  public: false,
  minNoticeMinutes: 120,
  bookingHorizonDays: 28,
  bufferBeforeMinutes: 0,
  bufferAfterMinutes: 0,
  cancelCutoffMinutes: 1440,
  lateCancelForfeits: true,
  lateCancelFeeAmount: 0,
  noShowForfeits: true,
  noShowFeeAmount: 0,
} satisfies Partial<AppointmentType>;

type Rules = Pick<
  AppointmentType,
  | 'minNoticeMinutes'
  | 'bookingHorizonDays'
  | 'bufferBeforeMinutes'
  | 'bufferAfterMinutes'
  | 'cancelCutoffMinutes'
  | 'lateCancelForfeits'
  | 'lateCancelFeeAmount'
  | 'noShowForfeits'
  | 'noShowFeeAmount'
>;

/** When it can be booked, and what canceling late or not coming costs. */
function RuleFields({ rules, currency }: { rules: Rules; currency: string }) {
  return (
    <>
    <fieldset className="space-y-4 border-t border-border pt-4">
      <legend className="sr-only">Booking rules</legend>
      <div className="grid gap-4 sm:grid-cols-2">
        <TimeBefore label="Members can book until" name="minNoticeMinutes" value={rules.minNoticeMinutes} none="The start" />
        <Field label="Days ahead it can be booked" name="bookingHorizonDays" type="number" min={1} max={180} required defaultValue={rules.bookingHorizonDays} />
        <Field label="Minutes kept free before" name="bufferBeforeMinutes" type="number" min={0} max={120} required defaultValue={rules.bufferBeforeMinutes} />
        <Field label="Minutes kept free after" name="bufferAfterMinutes" type="number" min={0} max={120} required defaultValue={rules.bufferAfterMinutes} />
      </div>
    </fieldset>
    <fieldset className="space-y-4 border-t border-border pt-4">
      <legend className="sr-only">Canceling and not coming</legend>
      <TimeBefore
        label="Members can cancel or move it at no cost until"
        name="cancelCutoffMinutes"
        value={rules.cancelCutoffMinutes}
        none="The start"
        hint="After that they can only cancel, and it counts as late. Nothing is charged for bookings made without an account, because nobody has proved who made them."
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-3">
          <Checkbox name="lateCancelForfeits" defaultChecked={rules.lateCancelForfeits} label="Canceling late loses the credit or payment" />
          <Field label={`Fee for canceling late (${currency})`} name="lateCancelFee" inputMode="decimal" defaultValue={minorToInput(rules.lateCancelFeeAmount, currency)} />
        </div>
        <div className="space-y-3">
          <Checkbox name="noShowForfeits" defaultChecked={rules.noShowForfeits} label="Not coming loses the credit or payment" />
          <Field label={`Fee for not coming (${currency})`} name="noShowFee" inputMode="decimal" defaultValue={minorToInput(rules.noShowFeeAmount, currency)} />
        </div>
      </div>
    </fieldset>
    </>
  );
}

function TypeForm({ type, coaches, locations, onCancel, onDone }: { type?: AppointmentType; coaches: Coach[]; locations: Location[]; onCancel: () => void; onDone: () => void }) {
  const { orgId, org } = useStaff();
  const currency = type?.currency ?? org.defaultCurrency;
  const rates = useLoad<TaxRate[]>(() => api.GET('/v1/orgs/{orgId}/tax-rates', { params: { path: { orgId } } }), [orgId]);
  const shown = type ?? NEW_TYPE;
  const [priced, setPriced] = useState(type ? type.priceAmount !== null : true);
  if (rates.error) return <ErrorNote>{rates.error}</ErrorNote>;
  if (!rates.data) return <Loading />;
  const rateChoices = rates.data.filter((r) => r.active || r.id === shown.taxRateId);
  const coachChoices = coaches.filter((c) => c.active || shown.coachUserIds?.includes(c.userId)).map((c) => ({ id: c.userId, name: c.name }));

  return (
    <Form
      submit={type ? 'Save changes' : 'Create type'}
      onCancel={onCancel}
      onSubmit={async (form) => {
        const amount = (name: string) => parseMoney(String(form.get(name) || '0'), currency);
        const priceAmount = priced ? parseMoney(String(form.get('price') ?? ''), currency) : null;
        if (priced && priceAmount === null) return `Enter the price as a number, or 0 if it is free. ${moneyHint(currency)}.`;
        const [lateCancelFeeAmount, noShowFeeAmount] = [amount('lateCancelFee'), amount('noShowFee')];
        if (lateCancelFeeAmount === null || noShowFeeAmount === null) return `Enter each fee as a number. ${moneyHint(currency)}.`;
        const coachUserIds = chosen(form, 'coachUserIds');
        if (coachUserIds?.length === 0) return 'Choose at least one coach, or every coach.';
        const locationIds = locations.length > 1 ? chosen(form, 'locationIds') : shown.locationIds;
        if (locationIds?.length === 0) return 'Choose at least one location, or every location.';
        const body = {
          name: text(form, 'name') ?? '',
          description: text(form, 'description') ?? null,
          durationMinutes: wholeNumber(form, 'durationMinutes') ?? 0,
          capacity: wholeNumber(form, 'capacity') ?? 1,
          bufferBeforeMinutes: wholeNumber(form, 'bufferBeforeMinutes') ?? 0,
          bufferAfterMinutes: wholeNumber(form, 'bufferAfterMinutes') ?? 0,
          startEveryMinutes: oneOf([15, 30, 60], Number(form.get('startEveryMinutes'))),
          priceAmount,
          taxRateId: priced ? (text(form, 'taxRateId') ?? null) : null,
          coachUserIds,
          locationIds,
          public: form.get('public') === 'on',
          minNoticeMinutes: Number(form.get('minNoticeMinutes')),
          bookingHorizonDays: wholeNumber(form, 'bookingHorizonDays') ?? 28,
          cancelCutoffMinutes: Number(form.get('cancelCutoffMinutes')),
          lateCancelForfeits: form.get('lateCancelForfeits') === 'on',
          lateCancelFeeAmount,
          noShowForfeits: form.get('noShowForfeits') === 'on',
          noShowFeeAmount,
        };
        const result = type
          ? await api.PATCH('/v1/orgs/{orgId}/appointment-types/{typeId}', { params: { path: { orgId, typeId: type.id } }, body })
          : await api.POST('/v1/orgs/{orgId}/appointment-types', { params: { path: { orgId } }, body });
        const message = failure(result, 'Could not save this type');
        if (message) return message;
        onDone();
      }}
    >
      {type && <p className="text-sm text-muted">Appointments that are already booked keep their time, length and price. The rules for canceling and not coming apply to them too.</p>}
      <Field label="Name" name="name" required maxLength={80} defaultValue={type?.name} placeholder="e.g. Personal training" />
      <Textarea label="Description (optional)" name="description" rows={2} maxLength={1000} defaultValue={shown.description ?? ''} hint="Shown to people when they book" />
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Length (minutes)" name="durationMinutes" type="number" min={5} max={480} required defaultValue={shown.durationMinutes} />
        <Field label="People" name="capacity" type="number" min={1} max={20} required defaultValue={shown.capacity} hint="More than one lets others join" />
        <Select label="Times offered" name="startEveryMinutes" defaultValue={shown.startEveryMinutes}>
          <option value={15}>Every 15 minutes</option>
          <option value={30}>Every half hour</option>
          <option value={60}>Every hour</option>
        </Select>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Select label="Paid for" value={priced ? 'price' : 'plan'} onChange={(event) => setPriced(event.target.value === 'price')} hint="Choose on each plan whether it covers this">
          <option value="price">Per session or plan</option>
          <option value="plan">Only by a plan</option>
        </Select>
        {priced && (
          <Field
            label={`Price per person (${currency})`}
            name="price"
            required
            inputMode="decimal"
            defaultValue={type?.priceAmount != null ? minorToInput(type.priceAmount, currency) : ''}
            hint="0 if it is free"
          />
        )}
        {priced && rateChoices.length > 0 && (
          <Select label="Tax" name="taxRateId" defaultValue={shown.taxRateId ?? ''}>
            <option value="">No tax</option>
            {rateChoices.map((r) => (
              <option key={r.id} value={r.id}>
                {taxLabel(r)}
              </option>
            ))}
          </Select>
        )}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Chosen legend="Given by" name="coachUserIds" choices={coachChoices} initial={shown.coachUserIds} all="Every coach" some="Only some coaches" />
        {locations.length > 1 && <Chosen legend="Where" name="locationIds" choices={locations} initial={shown.locationIds} all="Every location" some="Only some locations" />}
      </div>
      <Checkbox
        name="public"
        defaultChecked={shown.public}
        label="Anyone can book it from the gym’s booking link"
        hint="For intro sessions. No account is needed, and new people become leads. A price is paid at the gym."
      />
      <RuleFields rules={shown} currency={currency} />
    </Form>
  );
}
