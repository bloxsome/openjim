'use client';

import { useState } from 'react';
import { api, failure, type Location, type Product, type ProductVariant } from '@/lib/api';
import { useCommerce } from '@/components/commerce';
import { variantLabel, variantName } from '@/components/retail';
import { text, wholeNumber } from '@/lib/format';
import { useRequestId } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Field, Form, Notice, Select } from '../../../ui';
import { oneOf } from '../../choice';

const KINDS = ['receive', 'transfer', 'adjust'] as const;

const locationOptions = (list: Location[]) =>
  list.map((l) => (
    <option key={l.id} value={l.id}>
      {l.name}
    </option>
  ));

export function StockForm({ product, places: all, onCancel, onDone }: { product: Product; places: Location[]; onCancel: () => void; onDone: () => void }) {
  const { orgId } = useStaff();
  const { countedElsewhere, nameOf } = useCommerce();
  const places = all.filter((l) => !countedElsewhere(product, l.id));
  const request = useRequestId();
  const [kind, setKind] = useState<(typeof KINDS)[number]>('receive');
  const [from, setFrom] = useState(places[0]?.id ?? '');
  const variants = product.variants.filter((v) => v.active);
  const onHand = (v: ProductVariant) => v.stock.find((s) => s.locationId === from)?.onHand ?? 0;
  const there = places.length < all.length && (
    <Notice>
      The stock of {product.name} is kept in {nameOf(product.keptIn!)}
      {places.length > 0 && ` at ${all.filter((l) => !places.includes(l)).map((l) => l.name).join(', ')}`}. Receive, count and correct it there, and it changes here too.
    </Notice>
  );
  if (there && !places.length) return there;
  if (!places.length) return <p className="text-sm">Stock is kept at a location. Add one in Settings first.</p>;
  return (
    <Form
      submit={kind === 'receive' ? 'Add to stock' : kind === 'transfer' ? 'Move' : 'Correct'}
      onCancel={onCancel}
      onSubmit={async (form) => {
        const reason = text(form, 'reason');
        const common = { requestId: request.idFor(), locationId: from };
        let body;
        if (kind === 'adjust') {
          const typed = text(form, 'change') ?? '';
          if (!/^[+\-−]?\d{1,4}$/.test(typed) || Number(typed.replace('−', '-')) === 0) return 'Enter how many to add, or to take away with a minus in front, such as -2.';
          if (!reason) return 'Give a reason. It stays in the stock history.';
          body = { ...common, kind, variantId: text(form, 'variantId') ?? '', quantity: Number(typed.replace('−', '-')), reason };
        } else {
          const lines = variants.map((v) => ({ variantId: v.id, quantity: wholeNumber(form, `quantity-${v.id}`) ?? 0 }));
          if (lines.some((l) => Number.isNaN(l.quantity) || l.quantity > 9999)) return 'Enter whole numbers up to 9999.';
          const some = lines.filter((l) => l.quantity > 0);
          if (!some.length) return 'Enter how many of something.';
          const rest = { ...common, lines: some, ...(reason ? { reason } : {}) };
          body = kind === 'receive' ? { ...rest, kind } : { ...rest, kind, toLocationId: text(form, 'toLocationId') ?? '' };
        }
        const result = await api.POST('/v1/orgs/{orgId}/stock-changes', { params: { path: { orgId } }, body });
        request.settle(result);
        const message = failure(result, 'Could not change the stock');
        if (message) return message;
        onDone();
      }}
    >
      {there}
      <Select label="What happened" value={kind} onChange={(event) => setKind(oneOf(KINDS, event.target.value) ?? kind)}>
        <option value="receive">New stock came in</option>
        {places.length > 1 && <option value="transfer">Some moved to another location</option>}
        <option value="adjust">The number is wrong</option>
      </Select>
      {places.length > 1 && (
        <Select label={kind === 'transfer' ? 'From' : 'Location'} value={from} onChange={(event) => setFrom(event.target.value)}>
          {locationOptions(places)}
        </Select>
      )}
      {kind === 'transfer' && (
        <Select label="To" name="toLocationId" key={from}>
          {locationOptions(places.filter((l) => l.id !== from))}
        </Select>
      )}
      {kind === 'adjust' ? (
        <>
          <Select label="Which" name="variantId">
            {variants.map((v) => (
              <option key={v.id} value={v.id}>
                {variantLabel(product, v)}: {onHand(v)} now
              </option>
            ))}
          </Select>
          <Field label="Change" name="change" required autoComplete="off" placeholder="-2" hint="How many to add, or to take away with a minus in front" />
        </>
      ) : (
        variants.map((v) => (
          <Field
            key={v.id}
            label={variantName(v) || 'How many'}
            name={`quantity-${v.id}`}
            type="number"
            min={0}
            max={9999}
            hint={`${onHand(v)} there now`}
          />
        ))
      )}
      <Field label={kind === 'adjust' ? 'Reason' : 'Note (optional)'} name="reason" maxLength={200} placeholder={kind === 'adjust' ? 'e.g. damaged' : 'e.g. delivery 1042'} />
    </Form>
  );
}
