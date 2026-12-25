import type { OutsideItem, OutsideVariant } from '@openjim/provider-kit';
import { formatAmount } from '../../lib/format.js';
import { variantName } from '../retail/stock.js';

/**
 * Decides, without touching anything, what a sync has to do to the catalogue:
 * which product is which item, what is missing on which side, and what a
 * person has to decide. Both the sync and its preview start from here.
 */

export type Owner = 'openjim' | 'outside';
type Action = 'link' | 'create' | 'exclude';

export interface LocalVariant {
  id: string;
  size: string | null;
  color: string | null;
  sku: string | null;
  barcode: string | null;
  priceAmount: number;
}

export interface LocalProduct {
  id: string;
  name: string;
  description: string | null;
  currency: string;
  trackStock: boolean;
  active: boolean;
  /** Those still sold. */
  variants: LocalVariant[];
}

export interface Link {
  id: string;
  state: 'linked' | 'create' | 'excluded';
  productId: string | null;
  externalId: string | null;
  name: string;
}

export interface Problem {
  key: string;
  message: string;
  /** What it is about, by name. */
  subject?: string;
  productId?: string | undefined;
  externalId?: string | undefined;
  actions: Action[];
  candidates?: { id: string; name: string }[] | undefined;
}

export type Step =
  /** Make both sides the same. Without a product or an item, that is the one to create. `by` says what told that they belong together. */
  | { do: 'agree'; link?: Link | undefined; product?: LocalProduct | undefined; item?: OutsideItem | undefined; by?: Tier | undefined }
  | { do: 'ask'; problem: Problem }
  /** Linked with something that the outside system did not list. */
  | { do: 'missing'; link: Link; product: LocalProduct };

const lower = (text: string) => text.trim().toLowerCase();
/** The signs there are, as they compare. */
const keysOf = (signs: readonly (string | null)[]) => signs.flatMap((sign) => (sign ? [lower(sign)] : []));

/** The surest sign first. */
const TIERS = [
  /** OpenJim wrote its own id on it, but did not get to hear that it arrived. */
  { by: 'reference', ofItem: (i: OutsideItem) => i.variants.map((v) => v.reference), ofProduct: (p: LocalProduct) => p.variants.map((v) => v.id) },
  { by: 'barcode', ofItem: (i: OutsideItem) => i.variants.map((v) => v.barcode), ofProduct: (p: LocalProduct) => p.variants.map((v) => v.barcode) },
  { by: 'SKU', ofItem: (i: OutsideItem) => i.variants.map((v) => v.sku), ofProduct: (p: LocalProduct) => p.variants.map((v) => v.sku) },
  { by: 'name', ofItem: (i: OutsideItem) => [i.name], ofProduct: (p: LocalProduct) => [p.name] },
] as const;
type Tier = (typeof TIERS)[number]['by'];

interface Pairs {
  matched: { product: LocalProduct; item: OutsideItem; by: Tier }[];
  /** Everything that has more than one possible partner, or whose only one has. */
  unclear: { products: Map<LocalProduct, OutsideItem[]>; items: Map<OutsideItem, LocalProduct[]> };
}

/** Pair up products and items that are alike in one way only. The surest sign goes first, and two candidates are never chosen between. */
function pairUp(products: LocalProduct[], items: OutsideItem[], mayMatch: (p: LocalProduct, tier: Tier) => boolean): Pairs {
  const pairs: Pairs = { matched: [], unclear: { products: new Map(), items: new Map() } };
  let freeProducts = products;
  let freeItems = items;
  for (const { by: tier, ofItem, ofProduct } of TIERS) {
    const byKey = new Map<string, Set<LocalProduct>>();
    for (const product of freeProducts) {
      if (!mayMatch(product, tier)) continue;
      for (const key of keysOf(ofProduct(product))) byKey.set(key, (byKey.get(key) ?? new Set()).add(product));
    }
    const forItem = new Map<OutsideItem, LocalProduct[]>();
    const forProduct = new Map<LocalProduct, OutsideItem[]>();
    for (const item of freeItems) {
      const found = new Set<LocalProduct>();
      for (const key of keysOf(ofItem(item))) for (const product of byKey.get(key) ?? []) found.add(product);
      if (!found.size) continue;
      forItem.set(item, [...found]);
      for (const product of found) forProduct.set(product, [...(forProduct.get(product) ?? []), item]);
    }
    for (const [item, found] of forItem) {
      const [product] = found;
      if (found.length === 1 && forProduct.get(product!)!.length === 1) pairs.matched.push({ product: product!, item, by: tier });
      else {
        pairs.unclear.items.set(item, found);
        for (const p of found) pairs.unclear.products.set(p, forProduct.get(p)!);
      }
    }
    freeItems = freeItems.filter((i) => !forItem.has(i));
    freeProducts = freeProducts.filter((p) => !forProduct.has(p));
  }
  return pairs;
}

const MAX_LENGTH = { name: 120, variant: 40, sku: 60, barcode: 60, description: 2000 };

/** Why an item cannot be sold at OpenJim's till, if so. What the form for a product refuses has to be refused here too. */
function whyNot(item: OutsideItem, currency: string, there: string): string | undefined {
  if (item.unsupported) return item.unsupported;
  if (!item.name) return `It has no name in ${there}.`;
  if (item.name.length > MAX_LENGTH.name) return `Its name in ${there} is longer than ${MAX_LENGTH.name} characters. Shorten it there.`;
  if ((item.description?.length ?? 0) > MAX_LENGTH.description) return `Its description in ${there} is longer than ${MAX_LENGTH.description} characters. Shorten it there.`;
  const sold = item.variants.filter((v) => v.active);
  if (!sold.length) return `None of its variations is sold at your locations in ${there}.`;
  if (sold.length > 100) return `It has more than 100 variations in ${there}, which is more than OpenJim can hold.`;
  for (const v of sold) {
    const which = v.name ? `“${v.name}”` : 'it';
    if (v.price === null) return `The price of ${which} is typed in at the register in ${there}, and OpenJim needs a fixed one.`;
    if (v.price === 'varies') return `The price of ${which} differs between your locations in ${there}, and OpenJim has one price for all.`;
    if (v.price.currency !== currency) return `The price of ${which} in ${there} is in ${v.price.currency}, and your gym’s prices are in ${currency}.`;
    const { size, color } = optionsOf(v.name);
    if (Math.max(size?.length ?? 0, color?.length ?? 0) > MAX_LENGTH.variant) return `The variation name ${which} is longer than ${MAX_LENGTH.variant} characters. Shorten it in ${there}.`;
    if ((v.sku?.length ?? 0) > MAX_LENGTH.sku || (v.barcode?.length ?? 0) > MAX_LENGTH.barcode) return `The SKU or barcode of ${which} is longer than ${MAX_LENGTH.sku} characters.`;
  }
  return undefined;
}

export interface Situation {
  owner: Owner;
  currency: string;
  /** What the outside system is called. */
  there: string;
  products: LocalProduct[];
  items: OutsideItem[];
  links: Link[];
}

export function plan({ owner, currency, there, products, items, links }: Situation): Step[] {
  const steps: Step[] = [];
  const productById = new Map(products.map((p) => [p.id, p]));
  const itemById = new Map(items.map((i) => [i.id, i]));
  const byProduct = new Map(links.flatMap((l) => (l.productId ? [[l.productId, l] as const] : [])));
  const byItem = new Map(links.flatMap((l) => (l.externalId ? [[l.externalId, l] as const] : [])));

  for (const link of links) {
    if (link.state !== 'linked') continue;
    const product = productById.get(link.productId!)!;
    const item = itemById.get(link.externalId!);
    if (!item) steps.push({ do: 'missing', link, product });
    else steps.push({ do: 'agree', link, product, item });
  }

  // One put away there must not take the place of what is sold here, and one that staff asked to add as a product of its own is not compared.
  const freeItems = items.filter((i) => i.active && !byItem.has(i.id));
  // One that was being created over there may have arrived: only our own mark on it says so.
  const freeProducts = products.filter((p) => (byProduct.get(p.id)?.state ?? 'create') === 'create' && p.active);
  const { matched, unclear } = pairUp(freeProducts, freeItems, (p, tier) => tier === 'reference' || !byProduct.has(p.id));
  for (const { product, item, by } of matched) steps.push({ do: 'agree', link: byProduct.get(product.id), product, item, by });
  const isMatched = new Set<object>(matched.flatMap((m) => [m.product, m.item]));

  if (owner === 'outside') {
    for (const item of items) {
      const link = byItem.get(item.id);
      // What was never sold here and is not on sale any more is of no interest.
      if ((link && link.state !== 'create') || isMatched.has(item) || !item.active) continue;
      const candidates = unclear.items.get(item);
      if (candidates) steps.push({ do: 'ask', problem: unclearItem(item, candidates, there) });
      else steps.push({ do: 'agree', link, item });
    }
  } else {
    for (const product of freeProducts) {
      if (isMatched.has(product)) continue;
      const candidates = unclear.products.get(product);
      if (candidates) steps.push({ do: 'ask', problem: unclearProduct(product, candidates, there) });
      else steps.push({ do: 'agree', link: byProduct.get(product.id), product });
    }
  }

  // Whatever comes from outside must be something that can be sold here.
  if (owner === 'openjim') return steps;
  return steps.map((step): Step => {
    if (step.do !== 'agree' || !step.item?.active) return step;
    const reason = whyNot(step.item, currency, there);
    if (!reason) return step;
    const { item, product } = step;
    return { do: 'ask', problem: { key: `item:${item.id}`, message: `${item.name || 'An item without a name'} cannot be kept alike. ${reason}`, subject: item.name, externalId: item.id, productId: product?.id, actions: ['exclude'] } };
  });
}

const unclearItem = (item: OutsideItem, candidates: LocalProduct[], there: string): Problem => ({
  key: `item:${item.id}`,
  message: `${item.name} in ${there} could be more than one product here, or more than one item there could be the same product.`,
  subject: item.name,
  externalId: item.id,
  actions: ['link', 'create', 'exclude'],
  candidates: candidates.map((p) => ({ id: p.id, name: p.name })),
});

const unclearProduct = (product: LocalProduct, candidates: OutsideItem[], there: string): Problem => ({
  key: `product:${product.id}`,
  message: `${product.name} could be more than one item in ${there}, or more than one product here could be the same item.`,
  subject: product.name,
  productId: product.id,
  actions: ['link', 'create', 'exclude'],
  candidates: candidates.map((i) => ({ id: i.id, name: i.name })),
});

/** Which variant is which, among those of a product and an item that belong together. `known` maps outside ids to variants linked earlier. */
export function pairVariants(variants: LocalVariant[], outside: OutsideVariant[], known: Map<string, string>): Map<string, string> {
  const pairs = new Map(outside.flatMap((v) => (known.has(v.id) ? [[v.id, known.get(v.id)!] as const] : [])));
  const taken = new Set(known.values());
  const signs: [(v: OutsideVariant) => string | null, (v: LocalVariant) => string | null][] = [
    [(v) => v.reference, (v) => v.id],
    [(v) => v.barcode, (v) => v.barcode],
    [(v) => v.sku, (v) => v.sku],
    [(v) => v.name ?? '', (v) => variantName(v) ?? ''],
  ];
  for (const [there, here] of signs) {
    for (const v of outside) {
      if (pairs.has(v.id)) continue;
      const sign = there(v);
      const match = sign === null ? undefined : variants.find((own) => !taken.has(own.id) && here(own) !== null && lower(here(own)!) === lower(sign));
      if (!match) continue;
      pairs.set(v.id, match.id);
      taken.add(match.id);
    }
  }
  // With one of each there is nothing to confuse, whatever they are called.
  const [only] = outside;
  if (outside.length === 1 && variants.length === 1 && !pairs.size) pairs.set(only!.id, variants[0]!.id);
  return pairs;
}

/** "M, black" is a size and a color, as OpenJim itself writes it. Any other name stands where the size does. */
export function optionsOf(name: string | null, current?: Pick<LocalVariant, 'size' | 'color'>): Pick<LocalVariant, 'size' | 'color'> {
  if (current && variantName(current) === name) return { size: current.size, color: current.color };
  const parts = name?.split(', ').map((p) => p.trim()) ?? [];
  return parts.length === 2 && parts[0] && parts[1] ? { size: parts[0], color: parts[1] } : { size: name, color: null };
}

// Comparing ----------------------------------------------------------------------

/** The parts of a product that are kept alike, by the same ids on either side. */
export interface Face {
  name: string;
  description: string | null;
  active: boolean;
  counted: boolean;
  variants: { id: string; name: string | null; sku: string | null; barcode: string | null; price: number | null; active: boolean }[];
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);

/** `idOf` gives the variant here for an outside one; those that have none yet keep their own id. */
export function faceOfItem(item: OutsideItem, idOf: (externalId: string) => string | undefined): Face {
  return {
    name: item.name,
    description: item.description,
    active: item.active,
    counted: isCounted(item),
    variants: item.variants
      .map((v) => ({
        id: idOf(v.id) ?? v.id,
        name: v.name,
        sku: v.sku,
        barcode: v.barcode,
        price: v.price && v.price !== 'varies' ? v.price.amount : null,
        active: v.active,
      }))
      .toSorted(byId),
  };
}

/** OpenJim counts all variants of a product or none. */
export const isCounted = (item: OutsideItem): boolean => {
  const sold = item.variants.filter((v) => v.active);
  return sold.length > 0 && sold.every((v) => v.counted === 'all');
};

export function faceOfProduct(product: LocalProduct, retired: LocalVariant[] = []): Face {
  const face = (active: boolean) => (v: LocalVariant) => ({ id: v.id, name: variantName(v), sku: v.sku, barcode: v.barcode, price: v.priceAmount, active });
  return {
    name: product.name,
    description: product.description,
    active: product.active,
    counted: product.trackStock,
    variants: [...product.variants.map(face(true)), ...retired.map(face(false))].toSorted(byId),
  };
}

/** Key by key, because the database returns an object's keys in an order of its own. */
export function sameFace(a: Face, b: Face): boolean {
  const flat = (f: Face) => JSON.stringify([f.name, f.description, f.active, f.counted, f.variants.map((v) => [v.id, v.name, v.sku, v.barcode, v.price, v.active])]);
  return flat(a) === flat(b);
}

const quoted = (t: string | null) => (t === null ? 'none' : `“${t}”`);

/** What changed in a variant that was sold before and still is. */
function variantDifferences(old: Face['variants'][number], v: Face['variants'][number], currency: string): string[] {
  const words: string[] = [];
  const money = (n: number | null) => (n === null ? 'none' : formatAmount(n, currency));
  const which = v.name ? ` of ${v.name}` : '';
  if (old.name !== v.name) words.push(`variant ${quoted(old.name)} → ${quoted(v.name)}`);
  if (old.price !== v.price) words.push(`price${which} ${money(old.price)} → ${money(v.price)}`);
  if (old.sku !== v.sku) words.push(`SKU${which} ${old.sku ?? 'none'} → ${v.sku ?? 'none'}`);
  if (old.barcode !== v.barcode) words.push(`barcode${which} ${old.barcode ?? 'none'} → ${v.barcode ?? 'none'}`);
  return words;
}

/** What turning one into the other changes, in words: "price of M $20.00 → $22.00". Variants gone from sale are not news twice. */
export function differences(before: Face, after: Face, currency: string): string[] {
  const words: string[] = [];
  if (before.name !== after.name) words.push(`name ${quoted(before.name)} → ${quoted(after.name)}`);
  if (before.description !== after.description) words.push('description');
  if (before.active !== after.active) words.push(after.active ? 'on sale again' : 'no longer on sale');
  if (before.counted !== after.counted) words.push(after.counted ? 'stock is counted' : 'stock is not counted');
  const earlier = new Map(before.variants.map((v) => [v.id, v]));
  for (const v of after.variants) {
    const old = earlier.get(v.id);
    earlier.delete(v.id);
    if (!old?.active) {
      if (v.active) words.push(v.name ? `added ${v.name}` : 'added a variant');
      continue;
    }
    if (!v.active) {
      words.push(v.name ? `${v.name} is no longer sold` : 'a variant is no longer sold');
      continue;
    }
    words.push(...variantDifferences(old, v, currency));
  }
  for (const gone of earlier.values()) if (gone.active) words.push(gone.name ? `${gone.name} is no longer sold` : 'a variant is no longer sold');
  return words;
}
