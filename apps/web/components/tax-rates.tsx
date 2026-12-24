'use client';

import { useState } from 'react';
import { api, failure, type TaxRate } from '@/lib/api';
import { taxLabel, text } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Button, Card, ErrorNote, Field, Form, Loading, Modal, Select } from '@/app/ui';

/** The sales taxes a gym charges. A rate takes effect once it is chosen on a plan. */
export function TaxRatesCard() {
  const { orgId, can } = useStaff();
  const manage = can('org.update');
  const [dialog, setDialog] = useState<'new' | TaxRate>();
  const rates = useLoad<TaxRate[]>(() => api.GET('/v1/orgs/{orgId}/tax-rates', { params: { path: { orgId } } }), [orgId]);
  return (
    <Card
      title="Sales tax"
      actions={
        manage && (
          <Button small variant="secondary" onClick={() => setDialog('new')}>
            Add tax rate
          </Button>
        )
      }
    >
      <ErrorNote>{rates.error}</ErrorNote>
      {!rates.data && !rates.error && <Loading />}
      {rates.data?.length === 0 && (
        <p className="text-sm text-muted">No tax rates, so nothing you sell is taxed. {manage && 'Add a rate, then choose it on the plans it applies to.'}</p>
      )}
      {rates.data && rates.data.length > 0 && (
        <ul aria-label="Tax rates" className="divide-y divide-border">
          {rates.data.map((rate) => (
            <li key={rate.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                <span className="font-medium">{taxLabel(rate)}</span> {!rate.active && <Badge>Not in use</Badge>}
                <span className="block text-sm text-muted">{rate.inclusive ? 'Already in the price' : 'Added to the price'}</span>
              </span>
              {manage && (
                <span className="flex flex-wrap gap-2">
                  <Button small variant="secondary" onClick={() => setDialog(rate)}>
                    Edit
                  </Button>
                  <ActionButton
                    onAction={async () => {
                      const result = await api.PATCH('/v1/orgs/{orgId}/tax-rates/{taxRateId}', {
                        params: { path: { orgId, taxRateId: rate.id } },
                        body: { active: !rate.active },
                      });
                      const message = failure(result, 'Could not update the tax rate');
                      if (message) return message;
                      rates.reload();
                    }}
                  >
                    {rate.active ? 'Stop using' : 'Use again'}
                  </ActionButton>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {dialog && (
        <Modal title={dialog === 'new' ? 'Add tax rate' : `Edit ${dialog.name}`} onClose={() => setDialog(undefined)}>
          <TaxRateForm
            rate={dialog === 'new' ? undefined : dialog}
            onCancel={() => setDialog(undefined)}
            onDone={() => {
              setDialog(undefined);
              rates.reload();
            }}
          />
        </Modal>
      )}
    </Card>
  );
}

function TaxRateForm({ rate, onCancel, onDone }: { rate?: TaxRate; onCancel: () => void; onDone: () => void }) {
  const { orgId } = useStaff();
  return (
    <Form
      submit={rate ? 'Save changes' : 'Add tax rate'}
      onCancel={onCancel}
      onSubmit={async (form) => {
        const typed = text(form, 'percentage') ?? '';
        if (!/^\d{1,3}(\.\d{1,4})?$/.test(typed) || Number(typed) > 100) return 'Enter the rate as a percentage from 0 to 100 with at most four decimals, for example 8.875.';
        const body = { name: text(form, 'name') ?? '', percentage: Number(typed), inclusive: form.get('inclusive') === 'yes' };
        const result = rate
          ? await api.PATCH('/v1/orgs/{orgId}/tax-rates/{taxRateId}', { params: { path: { orgId, taxRateId: rate.id } }, body })
          : await api.POST('/v1/orgs/{orgId}/tax-rates', { params: { path: { orgId } }, body });
        const message = failure(result, 'Could not save the tax rate');
        if (message) return message;
        onDone();
      }}
    >
      {rate && (
        <p className="text-sm text-muted">
          A change applies to every sale and renewal from now on, on all plans with this tax. Invoices already made keep the rate they were made with.
        </p>
      )}
      <Field label="Name" name="name" required maxLength={60} defaultValue={rate?.name} placeholder="e.g. Sales tax" hint="Shown on invoices and receipts" />
      <Field label="Rate (%)" name="percentage" required inputMode="decimal" defaultValue={rate?.percentage} placeholder="8.875" />
      <Select label="How it is charged" name="inclusive" defaultValue={rate?.inclusive ? 'yes' : 'no'}>
        <option value="no">Added to the price at checkout</option>
        <option value="yes">Already in the price</option>
      </Select>
    </Form>
  );
}
