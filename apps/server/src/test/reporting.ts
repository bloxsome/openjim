import { randomUUID } from 'node:crypto';
import type { api } from '@openjim/contracts';
import type pg from 'pg';
import type { z } from 'zod';
import { registerOwner, unique, type Actor, type Harness } from './harness.js';
import { caller } from './training.js';

export type Report = z.infer<typeof api.Report>;
type Cell = string | number | null | undefined;

interface Sold {
  /** Before tax. */
  amount: number;
  tax?: number;
  planId?: string;
  kind?: 'plan' | 'product' | 'appointment' | 'fee';
}

/** A gym in New York whose past is written straight into the database, because the API only knows "now". */
export async function reportingGym(h: Harness) {
  const owner = await registerOwner(h);
  const call = caller(h);
  const at = `/orgs/${owner.orgId}`;
  const addLocation = async (name: string, timezone: string): Promise<string> => (await call(owner, 'POST', `${at}/locations`, { name, timezone })).body.id;
  const locationId = await addLocation('Main', 'America/New_York');
  const taxRate = (await call(owner, 'POST', `${at}/tax-rates`, { name: 'Sales tax', percentage: 10, inclusive: false })).body.id as string;

  const insert = async (table: string, fields: Record<string, unknown>, on: Pick<pg.PoolClient, 'query'> = h.db.pool): Promise<string> => {
    const row: Record<string, unknown> = { id: randomUUID(), org_id: owner.orgId, ...fields };
    const keys = Object.keys(row);
    await on.query(`insert into ${table} (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
    return row.id as string;
  };

  const person = (firstName: string, lastName = 'Member') =>
    insert('people', { first_name: firstName, last_name: lastName, email: `${unique()}@example.com`, status: 'active' });

  const plan = (name: string, fields: Record<string, unknown> = {}) =>
    insert('plans', { name, kind: 'recurring', price_amount: 10000, currency: 'USD', interval_unit: 'month', interval_count: 1, ...fields });

  const membership = (personId: string, planId: string, amount: number, start: string, end: string | null = null, fields: Record<string, unknown> = {}) =>
    insert('subscriptions', {
      person_id: personId,
      plan_id: planId,
      status: end ? 'canceled' : 'active',
      price_amount: amount,
      currency: 'USD',
      started_at: start,
      created_at: start,
      ended_at: end,
      ...fields,
    });

  /** An invoice made at `on`. `subscriptionId` makes it the bill for the period that starts then. */
  async function invoice(personId: string, on: string, sold: Sold[], { status = 'paid', currency = 'USD', subscriptionId = null as string | null } = {}) {
    const total = sold.reduce((n, s) => n + s.amount + (s.tax ?? 0), 0);
    const id = randomUUID();
    // In one transaction, at the end of which the database compares an invoice with its lines.
    const client = await h.db.pool.connect();
    try {
      await client.query('begin');
      await insert('invoices', {
        id,
        person_id: personId,
        subscription_id: subscriptionId,
        status,
        description: 'Sale',
        amount: total,
        tax_amount: sold.reduce((n, s) => n + (s.tax ?? 0), 0),
        currency,
        period_start: subscriptionId ? on : null,
        created_at: on,
      }, client);
      for (const [position, { amount, tax = 0, planId = null, kind = 'plan' }] of sold.entries()) {
        await insert('invoice_lines', {
          invoice_id: id, position, kind, plan_id: planId, description: 'Line', quantity: 1, unit_amount: amount, amount: amount + tax, tax_amount: tax,
          ...(tax ? { tax_rate_id: taxRate, tax_name: 'Sales tax', tax_rate_ppm: 100_000 } : {}),
        }, client);
      }
      await client.query('commit');
    } finally {
      client.release(true);
    }
    return { id, total, currency };
  }

  const payment = (
    of: { id: string; total: number; currency: string },
    on: string,
    { status = 'succeeded', settled = on, provider = 'fake' }: { status?: string; settled?: string; provider?: string } = {},
  ) =>
    insert('payments', {
      invoice_id: of.id, provider, status, amount: of.total, currency: of.currency, idempotency_key: randomUUID(), created_at: on,
      settled_at: status === 'succeeded' ? settled : null,
    });

  const refund = (paymentId: string, on: string, amount: number, { tax = 0, status = 'succeeded', currency = 'USD' } = {}) =>
    insert('refunds', { payment_id: paymentId, provider: 'fake', status, amount, tax_amount: tax, currency, idempotency_key: randomUUID(), created_at: on });

  const read = (path: string, query: Record<string, string> = {}, who: Actor = owner) => call(who, 'GET', `${at}/reports/${path}?${new URLSearchParams(query)}`);
  async function report(path: string, query: Record<string, string>, who: Actor = owner): Promise<Report> {
    const res = await read(path, query, who);
    if (res.status !== 200) throw new Error(JSON.stringify(res.body));
    return res.body;
  }
  async function csv(path: string, section: string, query: Record<string, string> = {}, who: Actor = owner) {
    const { statusCode, headers, body } = await h.app.inject({ url: `/v1${at}/reports/${path}/csv?${new URLSearchParams({ section, ...query })}`, headers: who.headers });
    return { statusCode, headers, body };
  }

  return { owner, at, call, locationId, addLocation, insert, person, plan, membership, invoice, payment, refund, read, report, csv };
}

export type ReportingGym = Awaited<ReturnType<typeof reportingGym>>;

/** Tiles as { 'net_revenue USD': [value, value of the period before] }. */
export const figuresOf = (report: Pick<Report, 'tiles'>): Record<string, [number | null, number | null]> =>
  Object.fromEntries(report.tiles.map((t) => [t.currency ? `${t.metric} ${t.currency}` : t.metric, [t.value, t.previous]]));

/** The cells of a section in these columns, row by row. */
export function table(report: Report, section: string, columns: string[]): Cell[][] {
  const found = report.sections.find((s) => s.key === section);
  if (!found) throw new Error(`No section ${section}`);
  return found.rows.map((row) => columns.map((c) => row[c]));
}
