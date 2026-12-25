'use client';

import { cameraReadsBarcodes } from '@openjim/checkin-code/camera';
import { useState } from 'react';
import { api, failure, type Product, type ProductVariant, type Sale, type SaleDetail } from '@/lib/api';
import { formatMoney, parseMoney, text } from '@/lib/format';
import { useStaff } from '@/lib/session';
import { Badge, Field, Form, Notice, type Tone } from '@/app/ui';
import { CameraReader, useKeyboardReader } from './readers';

export const variantName = (v: Pick<ProductVariant, 'size' | 'color'>) => [v.size, v.color].filter(Boolean).join(', ');
export const variantLabel = (product: Pick<Product, 'name'>, v: Pick<ProductVariant, 'size' | 'color'>) =>
  variantName(v) ? `${product.name} (${variantName(v)})` : product.name;

/** Twelve digits on a pack are the same code as those thirteen with a zero in front, and scanners differ in which they give. */
const barcodeKey = (code: string) => (/^0\d{12}$/.test(code.trim()) ? code.trim().slice(1) : code.trim().toLowerCase());

/** The one thing with this barcode or SKU. */
export function byCode<T extends { barcode: string | null; sku: string | null }>(items: readonly T[], code: string): T | undefined {
  const key = barcodeKey(code);
  return items.find((i) => i.barcode !== null && barcodeKey(i.barcode) === key) ?? items.find((i) => i.sku?.toLowerCase() === key);
}

/**
 * A typed discount to minor units: "5" or "10%" of what it is taken off. Null when it is neither, or more than that.
 */
export function parseDiscount(input: string, of: number, currency: string): number | null {
  const percent = /^(\d{1,3}(?:\.\d{1,2})?)\s*%$/.exec(input.trim());
  const amount = percent ? Math.round((of * Math.round(Number(percent[1]) * 100)) / 10_000) : parseMoney(input, currency);
  return amount === null || amount < 1 || amount > of ? null : amount;
}

export interface Discount {
  amount: number;
  reason: string;
}

export function DiscountForm({
  of,
  currency,
  current,
  onCancel,
  onSave,
}: {
  /** What it is taken off, before tax. */
  of: number;
  currency: string;
  current: Discount | undefined;
  onCancel: () => void;
  onSave: (discount: Discount | undefined) => void;
}) {
  return (
    <Form
      submit="Apply"
      onCancel={onCancel}
      onSubmit={async (form) => {
        const typed = text(form, 'amount');
        if (!typed) return onSave(undefined);
        const amount = parseDiscount(typed, of, currency);
        if (amount === null) return `Enter an amount up to ${formatMoney(of, currency)}, or a percentage such as 10%.`;
        const reason = text(form, 'reason');
        if (!reason) return 'Give a reason. It is shown on the invoice.';
        onSave({ amount, reason });
      }}
    >
      <Field
        label="Discount"
        name="amount"
        inputMode="text"
        autoComplete="off"
        defaultValue={current && formatMoney(current.amount, currency).replace(/[^\d.]/g, '')}
        hint={`An amount, or a percentage of ${formatMoney(of, currency)} such as 10%. Leave empty for none.`}
      />
      <Field label="Reason" name="reason" maxLength={200} defaultValue={current?.reason} placeholder="e.g. staff" hint="Shown on the invoice" />
    </Form>
  );
}

/** A scanner works at any time on the page this is on; the camera once it is turned on. */
export function ScanBar({ onCode, active, children }: { onCode: (code: string) => void; active: boolean; children?: string }) {
  const [camera, setCamera] = useState(false);
  const [reads, setReads] = useState(true);
  useKeyboardReader(onCode, active);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3 text-sm text-muted">
        <button
          type="button"
          className="rounded-control border border-border bg-surface px-2.5 py-1 font-medium whitespace-nowrap text-text hover:bg-background"
          onClick={() => {
            setCamera((on) => !on);
            void cameraReadsBarcodes().then(setReads);
          }}
        >
          {camera ? 'Turn camera off' : 'Scan with the camera'}
        </button>
        {children && <span className="hidden sm:inline">{children}</span>}
      </div>
      {camera && !reads && <p className="text-sm text-muted">The camera reads only QR codes in this browser. For the bar codes on products, use Chrome on Android, or connect a scanner.</p>}
      {camera && (
        <div className="max-w-sm">
          <CameraReader facing="environment" active={active} onRead={onCode} frame="aspect-video rounded-control bg-rail" />
        </div>
      )}
    </div>
  );
}

const saleTones: Record<Sale['status'], Tone> = {
  paid: 'good',
  at_reader: 'warn',
  settling: 'warn',
  on_account: 'info',
  unpaid: 'bad',
  written_off: 'bad',
  void: 'neutral',
};
const saleLabels: Record<Sale['status'], string> = {
  paid: 'Paid',
  at_reader: 'At the card reader',
  settling: 'Payment processing',
  on_account: 'On account',
  unpaid: 'Unpaid',
  written_off: 'Written off',
  void: 'Called off',
};

export function SaleStatus({ sale }: { sale: Pick<Sale, 'status' | 'refundedAmount' | 'amount'> }) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      <Badge tone={saleTones[sale.status]}>{saleLabels[sale.status]}</Badge>
      {sale.refundedAmount > 0 && <Badge tone="info">{sale.refundedAmount >= sale.amount ? 'Refunded' : 'Partly refunded'}</Badge>}
    </span>
  );
}

export const PAID_WITH: Record<NonNullable<SaleDetail['paidWith']> | 'other', string> = {
  cash: 'Cash',
  terminal: 'Card terminal',
  reader: 'Card reader',
  method: 'Stored payment method',
  account: 'On account',
  other: 'Other',
};

export function ReceiptForm({ saleId, email }: { saleId: string; email?: string | null }) {
  const { orgId } = useStaff();
  const [sent, setSent] = useState<string>();
  return (
    <div className="space-y-2">
      {email && <p className="text-sm text-muted">A receipt goes to {email} by itself.</p>}
      <Form
        submit="Email a receipt"
        busy="Sending…"
        className="space-y-3"
        variant="secondary"
        resetOnSuccess
        onSubmit={async (form) => {
          setSent(undefined);
          const to = text(form, 'email') ?? '';
          const result = await api.POST('/v1/orgs/{orgId}/sales/{saleId}/receipt', { params: { path: { orgId, saleId } }, body: { email: to } });
          const message = failure(result, 'Could not send the receipt') ?? (result.data as { problem: string | null }).problem;
          if (message) return message;
          setSent(to);
        }}
      >
        <Field label={email ? 'Send it to another address' : 'Email for a receipt'} name="email" type="email" required maxLength={254} autoComplete="off" />
      </Form>
      {sent && (
        <div role="status">
          <Notice tone="success">The receipt is on its way to {sent}.</Notice>
        </div>
      )}
    </div>
  );
}
