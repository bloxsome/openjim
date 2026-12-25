import { randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { expect } from 'vitest';
import { registerOwner, type Actor, type Harness } from './harness.js';

type Json = Record<string, any>;
export type Answer = Pick<LightMyRequestResponse, 'statusCode' | 'body' | 'json'>;

/** A gym that sells things, with shorthands for what a till does. */
export async function openShop(h: Harness) {
  const owner = await registerOwner(h);
  const org = `/orgs/${owner.orgId}`;
  const as = (actor: Actor) => (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, payload?: object): Promise<Answer> =>
    h.app.inject({ method, url: `/v1${org}${path}`, headers: actor.headers, ...(payload ? { payload } : {}) });
  const call = as(owner);
  /** Answer of a call that must succeed. */
  const ok = async (method: Parameters<typeof call>[0], path: string, payload?: object): Promise<any> => {
    const res = await call(method, path, payload);
    expect(res.statusCode, res.body).toBeLessThan(300);
    return res.statusCode === 204 ? undefined : res.json();
  };
  await ok('PUT', '/payment-provider', { provider: 'fake' });
  const locationId = (await ok('POST', '/locations', { name: 'Main', timezone: 'America/New_York' })).id as string;

  const product = async (body: Json, stock = 0): Promise<Json> => {
    const made = await ok('POST', '/products', { variants: [{ priceAmount: 500 }], name: `Water ${randomUUID().slice(0, 8)}`, ...body });
    if (stock) await receive(made.variants[0].id, stock);
    return made;
  };
  const receive = (variantId: string, quantity: number, at = locationId) =>
    ok('POST', '/stock-changes', { kind: 'receive', requestId: randomUUID(), locationId: at, lines: [{ variantId, quantity }] });
  const onHand = async (variantId: string, at = locationId): Promise<number> => {
    const [row] = (await h.db.pool.query('select coalesce(sum(quantity), 0)::int as n from stock_movements where variant_id = $1 and location_id = $2', [variantId, at])).rows;
    return row.n;
  };

  type Line = { variantId: string; quantity: number; discount?: { amount: number; reason: string } };
  type Cart = { lines: Line[]; personId?: string | null; discount?: { amount: number; reason: string } };
  /** Quote a cart and buy it at that price. */
  const buy = async ({ personId = null, ...cart }: Cart, payment: Json = { type: 'cash' }, extra: Json = {}) => {
    const { amount } = await ok('POST', '/till/quote', { locationId, personId, ...cart });
    return call('POST', '/sales', { requestId: randomUUID(), locationId, personId, expectedAmount: amount, payment, ...cart, ...extra });
  };
  const sold = async (cart: Cart, payment?: Json): Promise<Json> => {
    const res = await buy(cart, payment);
    expect(res.statusCode, res.body).toBe(201);
    return res.json();
  };
  const giveBack = (saleId: string, lines: Json[], extra: Json = {}) =>
    call('POST', `/sales/${saleId}/returns`, { requestId: randomUUID(), lines: lines.map((l) => ({ restock: true, quantity: 1, ...l })), ...extra });
  const reader = async (registrationCode: string): Promise<string> => {
    const label = `Reader ${randomUUID()}`;
    const { readers } = await ok('POST', '/card-readers', { locationId, label, reader: { registrationCode } });
    return readers.find((r: Json) => r.label === label).id;
  };

  /** Save a card for someone the way the app would. */
  const saveMethod = async (personId: string, providerMethodId: string): Promise<string> => {
    const base = `/people/${personId}/payment-methods`;
    const setup = await ok('POST', `${base}/setup`, {});
    h.fake.attachMethod({ providerCustomerId: setup.data.customerId }, providerMethodId);
    return (await ok('POST', base, { providerMethodId })).id;
  };
  const rows = async (sql: string, params: unknown[]): Promise<Json[]> => (await h.db.pool.query(sql, params)).rows;
  return { owner, orgId: owner.orgId, org, as, call, ok, locationId, product, receive, onHand, buy, sold, giveBack, reader, saveMethod, rows };
}

export type Shop = Awaited<ReturnType<typeof openShop>>;
