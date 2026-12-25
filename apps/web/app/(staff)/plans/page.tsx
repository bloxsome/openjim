'use client';

import { useState } from 'react';
import { api, failure, type AppointmentType, type ClassType, type Plan, type TaxRate } from '@/lib/api';
import { formatMoney, minorToInput, moneyHint, parseMoney, planLimits, planTerms, taxLabel, taxTerms, text, wholeNumber } from '@/lib/format';
import { useClassTypes } from '@/components/class-types';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, Checkbox, EmptyState, ErrorNote, Field, Form, Loading, Modal, PageHeader, Select, Table, Td, Textarea, Th } from '../../ui';
import { isKeyOf, oneOf } from '../choice';

const KIND_LABELS: Record<Plan['kind'], string> = { recurring: 'Membership', pack: 'Pack', drop_in: 'Drop-in' };
// One table for each kind of plan, in the order a gym thinks of them.
const KINDS: ReadonlyArray<{ kind: Plan['kind']; title: string; about: string }> = [
  { kind: 'recurring', title: 'Memberships', about: 'Charged again every period until canceled.' },
  { kind: 'pack', title: 'Packs', about: 'A number of classes, paid once.' },
  { kind: 'drop_in', title: 'Drop-ins', about: 'One visit, paid once.' },
];

export default function PlansPage() {
  const { orgId, org, can } = useStaff();
  const manage = can('plan.manage');
  const [dialog, setDialog] = useState<'new' | Plan>();
  const plans = useLoad<Plan[]>(() => api.GET('/v1/orgs/{orgId}/plans', { params: { path: { orgId } } }), [orgId]);

  return (
    <>
      <PageHeader
        title="Plans"
        subtitle="Memberships, packs and drop-ins you sell"
        actions={manage && <Button onClick={() => setDialog('new')}>New plan</Button>}
      />
      <Card>
        <ErrorNote>{plans.error}</ErrorNote>
        {!plans.data && !plans.error && <Loading />}
        {plans.data?.length === 0 && (
          <EmptyState title="No plans yet" action={manage ? <Button onClick={() => setDialog('new')}>New plan</Button> : undefined}>
            Create a recurring membership, a pack of classes or a single drop-in. Members need one of these to book classes.
          </EmptyState>
        )}
        <div className="space-y-8">
          {KINDS.map(({ kind, title, about }) => {
            // Plans still for sale first; the ones no longer sold stay listed below them.
            const ofKind = (plans.data ?? []).filter((plan) => plan.kind === kind).sort((x, y) => Number(y.active) - Number(x.active));
            if (ofKind.length === 0) return null;
            return (
              <section key={kind}>
                <div className="mb-2 flex flex-wrap items-baseline gap-x-3">
                  <h2 className="font-display text-lg">{title}</h2>
                  <p className="text-sm text-muted">{about}</p>
                </div>
                <Table
                  caption={title}
                  head={
                    <>
                      <Th className="sm:w-[46%]">Plan</Th>
                      <Th>Price</Th>
                      <Th>Status</Th>
                      <Th>
                        <span className="sr-only">Actions</span>
                      </Th>
                    </>
                  }
                >
                  {ofKind.map((plan) => (
                    <tr key={plan.id}>
                      <Td>
                        <span className="font-medium">{plan.name}</span>
                        <span className="block text-xs text-muted">{planTerms(plan)}</span>
                        {planLimits(plan) && <span className="block text-xs text-muted">{planLimits(plan)}</span>}
                        {plan.description && <span className="mt-1 block max-w-md text-xs whitespace-normal text-muted">{plan.description}</span>}
                      </Td>
                                            <Td>
                        {formatMoney(plan.priceAmount, plan.currency)}
                        {taxTerms(plan) && <span className="block text-xs text-muted">{taxTerms(plan)}</span>}
                      </Td>
                      <Td>
                        {plan.active ? <Badge tone="good">For sale</Badge> : <Badge>Not for sale</Badge>}
                        {plan.active && plan.membersMayChoose && <span className="mt-1 block text-xs text-muted">Members can change to it</span>}
                      </Td>
                      <Td>
                        {manage && (
                          <span className="flex flex-wrap gap-2">
                            <Button small variant="secondary" onClick={() => setDialog(plan)}>
                              Edit
                            </Button>
                            <ActionButton
                              confirm={
                                plan.active
                                  ? {
                                      title: `Stop selling ${plan.name}?`,
                                      body: 'Nobody can buy it any more. People who already have it keep it, and memberships keep renewing.',
                                      action: 'Stop selling',
                                    }
                                  : undefined
                              }
                              onAction={async () => {
                                const result = await api.PATCH('/v1/orgs/{orgId}/plans/{planId}', {
                                  params: { path: { orgId, planId: plan.id } },
                                  body: { active: !plan.active },
                                });
                                const message = failure(result, 'Could not update the plan');
                                if (message) return message;
                                plans.reload();
                              }}
                            >
                              {plan.active ? 'Stop selling' : 'Sell again'}
                            </ActionButton>
                          </span>
                        )}
                      </Td>
                    </tr>
                  ))}
                </Table>
              </section>
            );
          })}
        </div>
      </Card>
      {dialog && (
        <Modal title={dialog === 'new' ? 'New plan' : `Edit ${dialog.name}`} onClose={() => setDialog(undefined)}>
          <PlanForm
            plan={dialog === 'new' ? undefined : dialog}
            currency={dialog === 'new' ? org.defaultCurrency : dialog.currency}
            onCancel={() => setDialog(undefined)}
            onDone={() => {
              setDialog(undefined);
              plans.reload();
            }}
          />
        </Modal>
      )}
    </>
  );
}

const COVERS = ['all', 'some', 'none'] as const;
type Covers = (typeof COVERS)[number];
const INTERVAL_UNITS = ['week', 'month', 'year'] as const;

/** What the form says about a plan, new or not. A string is what to tell the person instead. */
function readFields(form: FormData, { currency, recurring, classes }: { currency: string; recurring: boolean; classes: Covers }) {
  const name = text(form, 'name') ?? '';
  const priceAmount = parseMoney(String(form.get('price') ?? ''), currency);
  if (priceAmount === null) return `Enter the price as a number, for example 49 or 49.50. ${moneyHint(currency)}.`;
  if (priceAmount > 100_000_000) return 'That price is too high.';
  const classCredits = wholeNumber(form, 'classCredits');
  if (Number.isNaN(classCredits) || (classCredits !== null && (classCredits < 1 || classCredits > 10_000))) return 'Credits must be a whole number between 1 and 10,000.';
  if (!recurring && classCredits === null) return 'Say how many credits this includes.';
  const classTypeIds = classes === 'all' ? null : classes === 'some' ? form.getAll('classTypeIds').map(String) : [];
  if (classes === 'some' && classTypeIds?.length === 0) return 'Choose at least one class type, or let the plan cover every class.';
  const holdFeeAmount = recurring ? parseMoney(String(form.get('holdFee') || '0'), currency) : 0;
  if (holdFeeAmount === null) return `Enter the hold fee as a number. ${moneyHint(currency)}.`;
  return {
    name,
    description: text(form, 'description') ?? null,
    priceAmount,
    classCredits,
    taxRateId: text(form, 'taxRateId') ?? null,
    holdFeeAmount,
    membersMayChoose: form.get('membersMayChoose') === 'on',
    classTypeIds,
    appointmentTypeIds: form.getAll('appointmentTypeIds').map(String),
    openGym: form.get('openGym') === 'on',
  };
}

/** What only a new plan says: how often a membership bills, or when the credits of a pack or drop-in expire. */
function readTerms(form: FormData, recurring: boolean) {
  if (recurring) {
    const intervalCount = wholeNumber(form, 'intervalCount');
    if (intervalCount === null || Number.isNaN(intervalCount) || intervalCount < 1 || intervalCount > 24) return 'The billing interval must be a whole number between 1 and 24.';
    return { intervalUnit: oneOf(INTERVAL_UNITS, form.get('intervalUnit')), intervalCount };
  }
  const expiresAfterDays = wholeNumber(form, 'expiresAfterDays');
  if (Number.isNaN(expiresAfterDays) || (expiresAfterDays !== null && (expiresAfterDays < 1 || expiresAfterDays > 3650))) return 'Expiry must be a whole number of days between 1 and 3650.';
  return { expiresAfterDays };
}

/** Writes the plan the form describes. Resolves to what to tell the person when that could not be done. */
async function savePlan(
  form: FormData,
  { orgId, plan, kind, currency, classes }: { orgId: string; plan: Plan | undefined; kind: Plan['kind']; currency: string; classes: Covers },
): Promise<string | undefined> {
  const recurring = kind === 'recurring';
  const fields = readFields(form, { currency, recurring, classes });
  if (typeof fields === 'string') return fields;
  if (plan) {
    const result = await api.PATCH('/v1/orgs/{orgId}/plans/{planId}', { params: { path: { orgId, planId: plan.id } }, body: fields });
    return failure(result, 'Could not save the plan');
  }

  const terms = readTerms(form, recurring);
  if (typeof terms === 'string') return terms;
  const { description, classCredits, holdFeeAmount, membersMayChoose, ...rest } = fields;
  const result = await api.POST('/v1/orgs/{orgId}/plans', {
    params: { path: { orgId } },
    body: {
      ...rest,
      kind,
      currency,
      classCredits,
      ...(description ? { description } : {}),
      ...(recurring ? { holdFeeAmount, membersMayChoose } : {}),
      ...terms,
    },
  });
  return failure(result, 'Could not create the plan');
}

function PlanForm(props: { plan?: Plan; currency: string; onCancel: () => void; onDone: () => void }) {
  const { orgId } = useStaff();
  const types = useClassTypes();
  const rates = useLoad<TaxRate[]>(() => api.GET('/v1/orgs/{orgId}/tax-rates', { params: { path: { orgId } } }), [orgId]);
  const appointmentTypes = useLoad<AppointmentType[]>(() => api.GET('/v1/orgs/{orgId}/appointment-types', { params: { path: { orgId } } }), [orgId]);
  const error = types.error ?? rates.error ?? appointmentTypes.error;
  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (!types.data || !rates.data || !appointmentTypes.data) return <Loading />;
  return <PlanFields {...props} types={types.data} rates={rates.data} appointmentTypes={appointmentTypes.data} />;
}

/** The form itself, once the class types, appointment types and tax rates it offers are known. */
function PlanFields({
  plan,
  currency,
  onCancel,
  onDone,
  types,
  rates,
  appointmentTypes,
}: {
  plan?: Plan;
  currency: string;
  onCancel: () => void;
  onDone: () => void;
  types: ClassType[];
  rates: TaxRate[];
  appointmentTypes: AppointmentType[];
}) {
  const { orgId } = useStaff();
  const [kind, setKind] = useState<Plan['kind']>(plan?.kind ?? 'recurring');
  const recurring = kind === 'recurring';
  const [classes, setClasses] = useState<Covers>(!plan?.classTypes ? 'all' : plan.classTypes.length ? 'some' : 'none');
  const covered = new Set(plan?.classTypes?.map((t) => t.id));
  const coveredAppointments = new Set(plan?.appointmentTypes.map((t) => t.id));
  const rateChoices = rates.filter((r) => r.active || r.id === plan?.tax?.id);

  return (
    <Form
      submit={plan ? 'Save changes' : 'Create plan'}
      onCancel={onCancel}
      onSubmit={async (form) => {
        const message = await savePlan(form, { orgId, plan, kind, currency, classes });
        if (message) return message;
        onDone();
      }}
    >
      {plan ? (
        <p className="text-sm text-muted">
          {KIND_LABELS[plan.kind]} · {planTerms(plan)}. People who already have this plan keep the price they bought it at. A change to what it covers
          applies to them too, from their next booking, and a change of tax from their next renewal.
        </p>
      ) : (
        <Select label="Type" value={kind} onChange={(event) => isKeyOf(KIND_LABELS, event.target.value) && setKind(event.target.value)}>
          <option value="recurring">Membership: billed on a schedule</option>
          <option value="pack">Pack: a number of classes or sessions, paid once</option>
          <option value="drop_in">Drop-in: a single visit, paid once</option>
        </Select>
      )}
      <Field label="Name" name="name" required maxLength={120} defaultValue={plan?.name} placeholder={recurring ? 'e.g. Unlimited monthly' : 'e.g. 10-class pack'} />
      <Field
        label={`Price (${currency})`}
        name="price"
        required
        inputMode="decimal"
        defaultValue={plan ? minorToInput(plan.priceAmount, plan.currency) : ''}
        placeholder={minorToInput(4900, currency)}
        hint={moneyHint(currency)}
      />
      {rateChoices.length > 0 && (
        <Select label="Tax" name="taxRateId" defaultValue={plan?.tax?.id ?? ''}>
          <option value="">No tax</option>
          {rateChoices.map((r) => (
            <option key={r.id} value={r.id}>
              {taxLabel(r)}, {r.inclusive ? 'already in the price' : 'added to the price'}
            </option>
          ))}
        </Select>
      )}
      <TermsFields plan={plan} kind={kind} currency={currency} />
      <CoverageFields
        classes={classes}
        onClasses={setClasses}
        types={types.filter((t) => t.active || covered.has(t.id))}
        covered={covered}
        appointmentTypes={appointmentTypes.filter((t) => t.active || coveredAppointments.has(t.id))}
        coveredAppointments={coveredAppointments}
      />
      <Checkbox name="openGym" label="Covers open gym" hint="Checking in without a class or appointment" defaultChecked={plan?.openGym ?? true} />
      {recurring && (
        <Checkbox
          name="membersMayChoose"
          label="Members can change to this plan themselves"
          hint="From another membership, if Settings → Memberships lets members change plans"
          defaultChecked={plan?.membersMayChoose ?? false}
        />
      )}
      <Textarea label="Description (optional)" name="description" rows={2} maxLength={2000} defaultValue={plan?.description ?? ''} />
    </Form>
  );
}

/** How often a membership bills and what a hold costs, or how many credits a pack or drop-in gives and for how long. */
function TermsFields({ plan, kind, currency }: { plan: Plan | undefined; kind: Plan['kind']; currency: string }) {
  const recurring = kind === 'recurring';
  return (
    <>
      {recurring && !plan && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Bill every" name="intervalCount" type="number" min={1} max={24} required defaultValue={1} />
          <Select label="Period" name="intervalUnit" defaultValue="month">
            <option value="week">Week(s)</option>
            <option value="month">Month(s)</option>
            <option value="year">Year(s)</option>
          </Select>
        </div>
      )}
      <Field
        key={kind}
        label={recurring ? 'Credits per billing period (optional)' : 'Credits'}
        name="classCredits"
        type="number"
        min={1}
        max={10000}
        required={!recurring}
        defaultValue={plan ? (plan.classCredits ?? '') : kind === 'drop_in' ? 1 : ''}
        hint={recurring ? 'Each class or appointment takes one. Leave empty for unlimited.' : 'Each class or appointment takes one'}
      />
      {recurring && (
        <Field
          label={`Fee while on hold (${currency}, optional)`}
          name="holdFee"
          inputMode="decimal"
          defaultValue={plan?.holdFeeAmount ? minorToInput(plan.holdFeeAmount, currency) : ''}
          hint="Charged when a hold begins and for every further billing period. Leave empty to charge nothing."
        />
      )}
      {!recurring && !plan && (
        <Field
          label="Days until unused credits expire (optional)"
          name="expiresAfterDays"
          type="number"
          min={1}
          max={3650}
          hint="Leave empty if they never expire"
        />
      )}
    </>
  );
}

/** Which classes and appointments the plan pays for. Types no longer offered stay listed while the plan covers them. */
function CoverageFields({
  classes,
  onClasses,
  types,
  covered,
  appointmentTypes,
  coveredAppointments,
}: {
  classes: Covers;
  onClasses: (classes: Covers) => void;
  types: Array<{ id: string; name: string }>;
  covered: Set<string>;
  appointmentTypes: AppointmentType[];
  coveredAppointments: Set<string>;
}) {
  return (
    <>
      {(types.length > 0 || appointmentTypes.length > 0) && (
        <Select label="Covers" value={classes} onChange={(event) => onClasses(oneOf(COVERS, event.target.value) ?? classes)}>
          <option value="all">Every class</option>
          {types.length > 0 && <option value="some">Only some class types</option>}
          {(appointmentTypes.length > 0 || classes === 'none') && <option value="none">No classes</option>}
        </Select>
      )}
      {classes === 'some' && (
        <fieldset>
          <legend className="text-sm font-medium">Class types covered</legend>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
            {types.map((t) => (
              <Checkbox key={t.id} name="classTypeIds" value={t.id} label={t.name} defaultChecked={covered.has(t.id)} />
            ))}
          </div>
        </fieldset>
      )}
      {appointmentTypes.length > 0 && (
        <fieldset>
          <legend className="text-sm font-medium">Appointments covered</legend>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
            {appointmentTypes.map((t) => (
              <Checkbox key={t.id} name="appointmentTypeIds" value={t.id} label={t.name} defaultChecked={coveredAppointments.has(t.id)} />
            ))}
          </div>
        </fieldset>
      )}
    </>
  );
}
