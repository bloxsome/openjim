'use client';

import { useRef, useState } from 'react';
import { api, failure, type Product, type ProductCategory, type ProductVariant, type TaxRate } from '@/lib/api';
import { useCommerce } from '@/components/commerce';
import { minorToInput, moneyHint, parseMoney, taxLabel, text, wholeNumber } from '@/lib/format';
import { useStaff } from '@/lib/session';
import { Button, Checkbox, Field, Form, Notice, Select, Textarea } from '../../../ui';

export function ProductForm({
  product,
  categories,
  taxRates,
  onCancel,
  onDone,
}: {
  product?: Product;
  categories: ProductCategory[];
  taxRates: TaxRate[];
  onCancel: () => void;
  onDone: () => void;
}) {
  const { org, orgId } = useStaff();
  const { nameOf } = useCommerce();
  // Decided there: a change made here would be gone with the next comparison.
  const kept = !!product?.keptIn;
  const currency = product?.currency ?? org.defaultCurrency;
  const next = useRef(0);
  const [rows, setRows] = useState<Array<{ key: string; variant?: ProductVariant }>>(() => {
    const sold = (product?.variants ?? []).filter((v) => v.active || !product!.active).map((variant) => ({ key: variant.id, variant }));
    return sold.length ? sold : [{ key: 'new' }];
  });
  const [tracked, setTracked] = useState(product?.trackStock ?? true);

  return (
    <Form
      submit={product ? 'Save changes' : 'Add product'}
      onCancel={onCancel}
      onSubmit={async (form) => {
        const variants = [];
        for (const { key, variant } of rows) {
          const priceAmount = parseMoney(text(form, `price-${key}`) ?? '', currency);
          if (priceAmount === null) return `Enter a price for every variant. ${moneyHint(currency)}.`;
          const cost = text(form, `cost-${key}`);
          const costAmount = cost ? parseMoney(cost, currency) : null;
          if (cost && costAmount === null) return `Enter a cost, or leave it empty. ${moneyHint(currency)}.`;
          const lowStockThreshold = tracked ? wholeNumber(form, `low-${key}`) : (variant?.lowStockThreshold ?? null);
          if (Number.isNaN(lowStockThreshold)) return 'Enter a whole number to warn at, or leave it empty.';
          variants.push({
            ...(variant ? { id: variant.id } : {}),
            size: text(form, `size-${key}`) ?? null,
            color: text(form, `color-${key}`) ?? null,
            sku: text(form, `sku-${key}`) ?? null,
            barcode: text(form, `barcode-${key}`) ?? null,
            priceAmount,
            costAmount,
            taxRateId: text(form, `tax-${key}`) ?? null,
            lowStockThreshold,
          });
        }
        const body = {
          name: text(form, 'name') ?? '',
          description: text(form, 'description') ?? null,
          categoryId: text(form, 'categoryId') ?? null,
          trackStock: tracked,
          allowOversell: tracked && form.get('allowOversell') === 'on',
          variants,
        };
        const result = product
          ? await api.PUT('/v1/orgs/{orgId}/products/{productId}', { params: { path: { orgId, productId: product.id } }, body: { ...body, active: kept ? product.active : form.get('active') === 'on' } })
          : await api.POST('/v1/orgs/{orgId}/products', { params: { path: { orgId } }, body });
        const message = failure(result, 'Could not save the product');
        if (message) return message;
        onDone();
      }}
    >
      {kept && (
        <Notice>
          This product is kept in {nameOf(product.keptIn!)}. Change its name, description, variants, prices and codes there, and they change here too. Its category, taxes and warnings are set
          here.
        </Notice>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" name="name" readOnly={kept} required maxLength={120} defaultValue={product?.name} placeholder="e.g. T-shirt" />
        <Select label="Category" name="categoryId" defaultValue={product?.category?.id ?? ''}>
          <option value="">None</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </div>
      <Textarea label="Description (optional)" name="description" readOnly={kept} rows={2} maxLength={2000} defaultValue={product?.description ?? ''} />
      {rows.map(({ key, variant }, index) => (
        <VariantFields
          key={key}
          id={key}
          variant={variant}
          title={rows.length > 1 ? `Variant ${index + 1}` : 'Price and codes'}
          currency={currency}
          taxRates={taxRates}
          kept={kept}
          tracked={tracked}
          onRemove={rows.length > 1 ? () => setRows(rows.filter((r) => r.key !== key)) : undefined}
        />
      ))}
      {!kept && (
        <Button small variant="secondary" onClick={() => setRows([...rows, { key: `new-${++next.current}` }])}>
          Add a variant
        </Button>
      )}
      <Checkbox label="Count the stock" disabled={kept} checked={tracked} onChange={(event) => setTracked(event.target.checked)} hint="Clear this for what never runs out, such as a coffee" />
      {tracked && <Checkbox label="Sell it even when none are left" name="allowOversell" defaultChecked={product?.allowOversell} hint="The stock then goes below zero" />}
      {product && <Checkbox label="On sale" name="active" disabled={kept} defaultChecked={product.active} hint="Clear this to take it off the till. What was sold stays in the books" />}
    </Form>
  );
}

/** The price, codes and tax of one variant. The field names end in `id`, which is how the form finds them again. */
function VariantFields({
  id,
  variant,
  title,
  currency,
  taxRates,
  kept,
  tracked,
  onRemove,
}: {
  id: string;
  variant: ProductVariant | undefined;
  title: string;
  currency: string;
  taxRates: TaxRate[];
  kept: boolean;
  tracked: boolean;
  onRemove: (() => void) | undefined;
}) {
  return (
    <fieldset className="space-y-3 rounded-lg border border-border p-3">
      <legend className="px-1 text-sm font-semibold">{title}</legend>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={`Price (${currency})`} name={`price-${id}`} readOnly={kept} required inputMode="decimal" defaultValue={variant && minorToInput(variant.priceAmount, currency)} />
        <Field label="Size" name={`size-${id}`} readOnly={kept} maxLength={40} defaultValue={variant?.size ?? ''} />
        <Field label="Color" name={`color-${id}`} readOnly={kept} maxLength={40} defaultValue={variant?.color ?? ''} />
        <Field label="Barcode" name={`barcode-${id}`} readOnly={kept} maxLength={60} autoComplete="off" defaultValue={variant?.barcode ?? ''} />
        <Field label="SKU" name={`sku-${id}`} readOnly={kept} maxLength={60} autoComplete="off" defaultValue={variant?.sku ?? ''} />
        <Select label="Tax" name={`tax-${id}`} defaultValue={variant?.taxRateId ?? ''}>
          <option value="">None</option>
          {taxRates
            .filter((t) => t.active || t.id === variant?.taxRateId)
            .map((t) => (
              <option key={t.id} value={t.id}>
                {taxLabel(t)}
              </option>
            ))}
        </Select>
        <Field
          label={`Cost (${currency})`}
          name={`cost-${id}`}
          inputMode="decimal"
          defaultValue={typeof variant?.costAmount === 'number' ? minorToInput(variant.costAmount, currency) : ''}
          hint="What one costs you, without sales tax. For the margin in reports"
        />
        {tracked && <Field label="Low at" name={`low-${id}`} inputMode="numeric" defaultValue={variant?.lowStockThreshold ?? ''} hint="Marked low when this many or fewer are left" />}
      </div>
      {!kept && onRemove && (
        <Button small variant="danger" onClick={onRemove}>
          {variant ? 'Stop selling this variant' : 'Remove'}
        </Button>
      )}
    </fieldset>
  );
}
