import { randomUUID } from 'node:crypto';
import type { api } from '@openjim/contracts';
import { CommerceRefusedError, type OutsideItem, type OutsideVariant } from '@openjim/provider-kit';
import { and, asc, eq, inArray, notInArray } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/client.js';
import { commerceLinks, commerceVariants, orgs, products, productVariants } from '../../db/schema.js';
import { HttpError } from '../../lib/errors.js';
import { isUniqueViolation, violatedConstraint } from '../../lib/pg.js';
import { createProduct, listProducts, updateProduct, whoHasCode } from '../retail/catalogue.js';
import { variantName } from '../retail/stock.js';
import { holdSettings, type Sync } from './connection.js';
import { Findings, note } from './log.js';
import {
  differences,
  faceOfItem,
  faceOfProduct,
  isCounted,
  optionsOf,
  pairVariants,
  plan,
  sameFace,
  type Face,
  type Link,
  type LocalProduct,
  type LocalVariant,
  type Owner,
  type Step,
} from './matching.js';

/** What both sides looked like when they last agreed. */
interface Agreed {
  here: Face;
  there: Face;
}

type Agree = Extract<Step, { do: 'agree' }>;
type ProductFields = z.infer<typeof api.UpdateProductBody>;

const toLink = ({ id, state, productId, externalId, name }: typeof commerceLinks.$inferSelect): Link => ({ id, state, productId, externalId, name });

/** Everything there is on this side to compare with the other one. */
export async function hereNow(tx: Tx): Promise<{ products: LocalProduct[]; links: Link[]; currency: string }> {
  const [org] = await tx.select({ currency: orgs.defaultCurrency }).from(orgs);
  return { products: await listProducts(tx, false), links: (await tx.select().from(commerceLinks)).map(toLink), currency: org!.currency };
}

/** Make the products on both sides the same, the way of the side that owns them. */
export async function syncCatalogue(sync: Sync, now: Date): Promise<void> {
  const { db, provider, connection, locations } = sync;
  const { orgId, owner } = connection;
  const findings = new Findings(db, orgId, 'catalogue');
  const items = await provider.listItems(orgId, locations.map((l) => l.externalId));
  const here = await db.withOrg(orgId, hereNow);
  const steps = plan({ ...here, owner, items, there: provider.displayName });

  const missing = steps.filter((s) => s.do === 'missing');
  // Not being in the list proves nothing. Only what the other side says was deleted is taken for deleted.
  const deleted = new Set(missing.length ? await provider.findDeleted(orgId, missing.map((s) => s.link.externalId!)) : []);

  for (const step of steps) {
    await sync.stillWorking();
    if (step.do === 'ask') await findings.raise(step.problem);
    else if (step.do === 'agree') await (owner === 'outside' ? takeOver : write)(sync, step, findings);
    else if (deleted.has(step.link.externalId!)) await deletedThere(sync, step, findings);
  }
  await findings.done(now);
}

async function deletedThere({ db, provider, connection }: Sync, { link, product }: Extract<Step, { do: 'missing' }>, findings: Findings): Promise<void> {
  const { orgId, owner } = connection;
  const there = provider.displayName;
  if (owner === 'openjim') {
    // It may have been a mistake or meant, and only the gym knows.
    const message = `${product.name} was deleted in ${there}.`;
    if (product.active) await findings.raise({ key: `product:${product.id}`, message, subject: product.name, productId: product.id, actions: ['create', 'exclude'] });
    return;
  }
  await db.withOrg(orgId, async (tx) => {
    await holdSettings(tx, connection);
    const [gone] = await tx.delete(commerceLinks).where(and(eq(commerceLinks.id, link.id), eq(commerceLinks.state, 'linked'))).returning();
    if (!gone) return;
    if (product.active) await updateProduct(tx, orgId, product.id, { ...(await fieldsOf(tx, product.id)), active: false });
    await note(tx, orgId, 'catalogue', `${product.name} was deleted in ${there}, so it is no longer sold here. What it sold and its stock history stay.`, { productId: product.id });
  });
}

// OpenJim's side follows ----------------------------------------------------------

/** A product as its form sends it, to change some of it. */
async function fieldsOf(tx: Tx, productId: string) {
  const [product] = await tx.select().from(products).where(eq(products.id, productId));
  const variants = await tx
    .select()
    .from(productVariants)
    .where(and(eq(productVariants.productId, productId), eq(productVariants.active, true)))
    .orderBy(asc(productVariants.position));
  const { name, description, categoryId, trackStock, allowOversell, active } = product!;
  return {
    name,
    description,
    categoryId,
    trackStock,
    allowOversell,
    active,
    variants: variants.map(({ id, size, color, sku, barcode, priceAmount, taxRateId, costAmount, lowStockThreshold }) => ({ id, size, color, sku, barcode, priceAmount, taxRateId, costAmount, lowStockThreshold })),
  };
}

/** The unique keys that say another sync, or a person, has linked the same thing meanwhile. */
const isLinkTaken = (err: unknown) => isUniqueViolation(err) && !!violatedConstraint(err)?.startsWith('commerce_');

async function takeOver(sync: Sync, step: Agree, findings: Findings): Promise<void> {
  const { db, provider, connection } = sync;
  const { orgId } = connection;
  const item = step.item!;
  const sold = item.variants.filter((v) => v.active);
  const key = `item:${item.id}`;
  const about = { subject: item.name, externalId: item.id, productId: step.product?.id };
  try {
    await db.withOrg(orgId, (tx) => takeOverIn(tx, sync, step));
  } catch (err) {
    if (isLinkTaken(err)) return;
    let reason = err instanceof HttpError ? err.message : undefined;
    if (isUniqueViolation(err)) {
      const codes = { barcodes: sold.flatMap((v) => v.barcode ?? []), skus: sold.flatMap((v) => v.sku ?? []) };
      reason = (await db.withOrg(orgId, (tx) => whoHasCode(tx, step.product?.id, codes))) ?? 'Two of its variations have the same barcode or SKU';
    }
    if (!reason) throw err;
    await findings.raise({ key, message: `${item.name} cannot be kept alike. ${reason}.`, ...about, actions: ['exclude'] });
    return;
  }
  if (item.active && !isCounted(item) && sold.some((v) => v.counted !== 'none')) {
    const message = `${provider.displayName} counts the stock of ${item.name} for some variations or locations only, so it is not counted here. Count all of them there, or none.`;
    await findings.raise({ key, message, ...about, actions: ['exclude'] });
  }
}

type Fields = Awaited<ReturnType<typeof fieldsOf>>;
/** A product here that follows an item, and how it is under lock. */
interface Own {
  product: LocalProduct;
  before: Fields;
}

async function takeOverIn(tx: Tx, { provider, connection }: Sync, { link, item, product, by }: Agree): Promise<void> {
  const { orgId } = connection;
  await holdSettings(tx, connection);
  const [row] = await tx.select().from(commerceLinks).where(eq(commerceLinks.externalId, item!.id)).for('update');
  // Staff left it out, or another sync got here first.
  if (row?.state === 'excluded' || row?.id !== link?.id) return;
  const { id, name, active } = item!;
  const sold = item!.variants.filter((v) => v.active);

  // Read again under lock: someone may be changing its tax or category right now.
  if (product) await tx.select({ id: products.id }).from(products).where(eq(products.id, product.id)).for('update');
  const own = product && { product, before: await fieldsOf(tx, product.id) };
  const known = row ? await tx.select().from(commerceVariants).where(eq(commerceVariants.linkId, row.id)) : [];
  const { productId, changes } = await follow(tx, orgId, item!, variantsOf(sold, own?.before.variants ?? [], new Map(known.map((k) => [k.externalId, k.variantId]))), own);

  const about = { productId, externalId: id };
  const there = provider.displayName;
  const [linked] = await tx
    .insert(commerceLinks)
    .values({ ...(row ? { id: row.id } : {}), orgId, state: 'linked', productId: productId!, externalId: id, name })
    .onConflictDoUpdate({ target: commerceLinks.id, set: { state: 'linked', productId: productId!, name } })
    .returning();
  if (active && sold.length) await linkVariants(tx, orgId, linked!.id, sold.map((v) => v.id), await activeVariantIds(tx, productId!));
  if (!product) await note(tx, orgId, 'catalogue', `Added ${name} from ${there}.`, about);
  else if (!row || row.state !== 'linked') await note(tx, orgId, 'catalogue', `Linked ${product.name} with ${name} in ${there}${by ? `, which has the same ${by === 'reference' ? 'mark' : by}` : ''}.`, about);
  if (changes.length) await note(tx, orgId, 'catalogue', `Changed ${product!.name} to how it is in ${there}: ${changes.join(', ')}.`, about);
}

/** The variants an item is sold in, as the form for a product sends them. `known` maps outside ids to variants linked earlier. */
function variantsOf(sold: OutsideVariant[], before: Fields['variants'], known: Map<string, string>): ProductFields['variants'] {
  const pairs = pairVariants(before, sold, known);
  const ownVariants = new Map(before.map((v) => [v.id, v]));
  const [sibling] = before;
  return sold.map((v) => {
    const variantId = pairs.get(v.id);
    const own = variantId ? ownVariants.get(variantId) : undefined;
    const priceAmount = v.price && v.price !== 'varies' ? v.price.amount : 0;
    // Taxes, costs and warnings are OpenJim's own. A new variant is taxed like the ones it joins.
    const kept = { taxRateId: own?.taxRateId ?? (own ? null : (sibling?.taxRateId ?? null)), costAmount: own?.costAmount ?? null, lowStockThreshold: own?.lowStockThreshold ?? null };
    return { ...(variantId ? { id: variantId } : {}), ...optionsOf(v.name, own), sku: v.sku, barcode: v.barcode, priceAmount, ...kept };
  });
}

/** Make the product here what the item is, or add it. Returns its id, and in words what was changed about one that was here already. */
async function follow(tx: Tx, orgId: string, item: OutsideItem, variants: ProductFields['variants'], own: Own | undefined): Promise<{ productId: string | undefined; changes: string[] }> {
  const productId = own?.product.id;
  if (!item.active || !variants.length) {
    // Put away there: only that is taken over, because the rest may be anything by now.
    if (!own?.before.active) return { productId, changes: [] };
    await updateProduct(tx, orgId, own.product.id, { ...own.before, active: false });
    return { productId, changes: ['no longer on sale'] };
  }
  const wanted = {
    ...(own?.before ?? { categoryId: null, allowOversell: false }),
    name: item.name,
    description: item.description,
    trackStock: isCounted(item),
    active: true,
    variants,
  };
  if (!own) return { productId: await createProduct(tx, orgId, wanted), changes: [] };
  const { product } = own;
  const face = (f: ProductFields): Face => faceOfProduct({ ...f, id: product.id, currency: '', variants: f.variants.map((v, i) => ({ ...v, id: v.id ?? `new-${i}` })) });
  const [old, next] = [face(own.before), face(wanted)];
  if (sameFace(old, next)) return { productId, changes: [] };
  await updateProduct(tx, orgId, product.id, wanted);
  return { productId, changes: differences(old, next, product.currency) };
}

/** In the order they were saved in, which is the order they were given in. */
const activeVariantIds = async (tx: Tx, productId: string): Promise<string[]> => (await fieldsOf(tx, productId)).variants.map((v) => v.id);

/** Remember which variant is which. Ones that are gone from the other side lose their link, and with it the count they had agreed on. */
async function linkVariants(tx: Tx, orgId: string, linkId: string, externalIds: string[], variantIds: string[]): Promise<void> {
  await tx.delete(commerceVariants).where(and(eq(commerceVariants.linkId, linkId), notInArray(commerceVariants.externalId, externalIds)));
  await addVariants(tx, orgId, linkId, externalIds.map((externalId, i) => ({ externalId, variantId: variantIds[i]! })));
}

async function addVariants(tx: Tx, orgId: string, linkId: string, pairs: { externalId: string; variantId: string }[]): Promise<void> {
  if (!pairs.length) return;
  const known = await tx.select().from(commerceVariants).where(eq(commerceVariants.linkId, linkId));
  const isKnown = (p: { externalId: string; variantId: string }) => known.some((k) => k.externalId === p.externalId && k.variantId === p.variantId);
  const fresh = pairs.filter((p) => !isKnown(p));
  if (!fresh.length) return;
  await tx.delete(commerceVariants).where(and(eq(commerceVariants.linkId, linkId), inArray(commerceVariants.variantId, fresh.map((p) => p.variantId))));
  await tx.insert(commerceVariants).values(fresh.map(({ externalId, variantId }) => ({ orgId, linkId, externalId, variantId })));
}

// The other side follows -----------------------------------------------------------

async function write(sync: Sync, step: Agree, findings: Findings): Promise<void> {
  const { db, provider, connection, locations } = sync;
  const { orgId } = connection;
  const there = provider.displayName;
  const product = step.product!;
  const { item } = step;

  const ready = await db.withOrg(orgId, async (tx) => {
    await holdSettings(tx, connection);
    const [row] = await tx.select().from(commerceLinks).where(eq(commerceLinks.productId, product.id));
    if (row?.state === 'excluded' || row?.id !== step.link?.id) return;
    if (row) {
      const known = await tx.select().from(commerceVariants).where(eq(commerceVariants.linkId, row.id));
      const gone = known.filter((k) => !product.variants.some((v) => v.id === k.variantId)).map((k) => k.variantId);
      const retired = gone.length ? await tx.select().from(productVariants).where(inArray(productVariants.id, gone)) : [];
      return { link: row, known, retired };
    }
    // Written down before the item is made, because its id is what makes the request the same one when the answer is lost.
    const [made] = await tx
      .insert(commerceLinks)
      .values({ id: randomUUID(), orgId, state: item ? 'linked' : 'create', productId: product.id, externalId: item?.id ?? null, name: product.name })
      .onConflictDoNothing()
      .returning();
    return made && { link: made, known: [], retired: [] };
  });
  if (!ready) return;
  const { link, known, retired } = ready;
  const pairs = item ? pairVariants(product.variants, item.variants, new Map(known.map((k) => [k.externalId, k.variantId]))) : new Map<string, string>();
  const externalOf = new Map([...pairs].map(([externalId, variantId]) => [variantId, externalId]));

  const here = faceOfProduct(product, retired);
  const theirs = (i: OutsideItem) => faceOfItem(i, (externalId) => pairs.get(externalId));
  const agreed = link.agreed as Agreed | null;
  // Compared with how each side looked last time, not with each other: the other side may write things its own way.
  if (item && agreed && link.state === 'linked' && sameFace(here, agreed.here) && sameFace(theirs(item), agreed.there)) return;

  const input = (v: LocalVariant, active: boolean) => ({
    ...(externalOf.has(v.id) ? { id: externalOf.get(v.id)! } : {}),
    reference: v.id,
    name: variantName(v),
    sku: v.sku,
    barcode: v.barcode,
    price: { amount: v.priceAmount, currency: product.currency },
    active,
  });
  let saved: OutsideItem;
  try {
    saved = await provider.saveItem(orgId, {
      ...(item ? { itemId: item.id } : {}),
      key: link.id,
      locationIds: locations.map((l) => l.externalId),
      name: product.name,
      description: product.description,
      active: product.active,
      counted: product.trackStock,
      variants: [...product.variants.map((v) => input(v, true)), ...retired.filter((v) => externalOf.has(v.id)).map((v) => input(v, false))],
    });
  } catch (err) {
    if (!(err instanceof CommerceRefusedError)) throw err;
    const message = `${product.name} could not be saved in ${there}. ${err.message}`;
    await findings.raise({ key: `product:${product.id}`, message, subject: product.name, productId: product.id, actions: ['exclude'] });
    return;
  }

  for (const v of saved.variants) if (v.reference && product.variants.some((own) => own.id === v.reference)) pairs.set(v.id, v.reference);
  await db.withOrg(orgId, async (tx) => {
    await holdSettings(tx, connection);
    const after: Agreed = { here, there: theirs(saved) };
    const set = { state: 'linked' as const, externalId: saved.id, name: saved.name, agreed: after };
    const [linked] = await tx.update(commerceLinks).set(set).where(and(eq(commerceLinks.id, link.id), eq(commerceLinks.state, link.state))).returning();
    if (!linked) return;
    await addVariants(tx, orgId, link.id, [...pairs].map(([externalId, variantId]) => ({ externalId, variantId })));
    const about = { productId: product.id, externalId: saved.id };
    const tell = (message: string) => note(tx, orgId, 'catalogue', message, about);
    if (!item) return tell(`Added ${product.name} to ${there}.`);
    const changes = differences(theirs(item), after.there, product.currency);
    const list = changes.length ? `: ${changes.join(', ')}` : '';
    // Linked before, and only compared anew because the settings changed.
    const isNews = !step.link || step.link.state !== 'linked' || !known.length;
    if (!agreed && isNews) return tell(`Linked ${product.name} with ${item.name} in ${there}${step.by && step.by !== 'reference' ? `, which has the same ${step.by}` : ''}${list && `, and made it the same${list}`}.`);
    if (!changes.length) return;
    // Changed there and not here: the gym should know that its change did not last.
    const theirChange = agreed && !sameFace(theirs(item), agreed.there) && sameFace(here, agreed.here);
    await tell(theirChange ? `${product.name} was changed in ${there}, and changed back${list}.` : `Changed ${product.name} in ${there}${list}.`);
  });
}

// Looking ahead ---------------------------------------------------------------------

/** What a first sync with these settings would do. */
export function foresee(owner: Owner, there: string, currency: string, here: { products: LocalProduct[]; links: Link[] }, items: OutsideItem[]) {
  const steps = plan({ ...here, owner, currency, there, items });
  const agree = steps.filter((s) => s.do === 'agree');
  const linked = agree.filter((s) => s.item && s.product);
  const changes = linked.flatMap(({ item, product }) => {
    const pairs = pairVariants(product!.variants, item!.variants, new Map());
    const [mine, theirs] = [faceOfProduct(product!), faceOfItem(item!, (id) => pairs.get(id))];
    const words = owner === 'outside' ? differences(mine, { ...theirs, variants: theirs.variants.filter((v) => v.active) }, currency) : differences(theirs, mine, currency);
    return words.length ? [`${product!.name}: ${words.join(', ')}`] : [];
  });
  return {
    linked: linked.length,
    created: agree.filter((s) => !s.item || !s.product).map((s) => (s.product ?? s.item)!.name),
    changes,
    questions: steps.flatMap((s) => (s.do === 'ask' ? [s.problem.message] : [])),
  };
}
