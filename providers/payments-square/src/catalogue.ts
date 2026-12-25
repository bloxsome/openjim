import type { OutsideItem, OutsideVariant, SaveItemInput } from '@openjim/provider-kit';
import type { SquareCatalogObject, SquareItem, SquareLocationOverride, SquareVariation } from './client.js';
import { toMoney } from './mapping.js';

/** What Square itself calls the only variation of an item. */
const ONLY_VARIATION = 'Regular';

/** Things on a shelf. Appointments, gift cards, donations and tickets are sold in Square too, and are no products here. */
const PRODUCT_TYPES = new Set(['REGULAR', 'FOOD_AND_BEV']);
export const isProduct = (item: SquareItem): boolean => PRODUCT_TYPES.has(item.item_data?.product_type ?? 'REGULAR');

const isAt = (object: SquareCatalogObject, locationId: string): boolean =>
  object.present_at_all_locations === false
    ? (object.present_at_location_ids ?? []).includes(locationId)
    : !(object.absent_at_location_ids ?? []).includes(locationId);

export function toItem(item: SquareItem, locationIds: string[]): OutsideItem {
  const data = item.item_data ?? {};
  const variations = (data.variations ?? []).filter((v) => !v.is_deleted);
  const byMeasure = variations.some((v) => v.item_variation_data?.measurement_unit_id);
  return {
    id: item.id,
    name: data.name?.trim() ?? '',
    description: (data.description_plaintext ?? data.description)?.trim() || null,
    active: !data.is_archived && locationIds.some((id) => isAt(item, id)),
    ...(byMeasure ? { unsupported: 'It is sold by weight or length in Square, and OpenJim only sells whole pieces.' } : {}),
    variants: variations.map((v) => toVariant(v, locationIds, variations.length === 1)),
  };
}

function toVariant(variation: SquareVariation, locationIds: string[], only: boolean): OutsideVariant {
  const data = variation.item_variation_data ?? {};
  const name = data.name?.trim() || null;
  const sold = locationIds.filter((id) => isAt(variation, id));
  const places = sold.length ? sold : locationIds;
  const overrides = new Map((data.location_overrides ?? []).map((o) => [o.location_id, o]));
  const prices = places.map((id) => {
    const own = overrides.get(id);
    const typedIn = (own?.pricing_type ?? data.pricing_type) === 'VARIABLE_PRICING';
    const price = own?.price_money ?? data.price_money;
    return typedIn || !price ? null : toMoney(price);
  });
  const [price = null] = prices;
  const same = prices.every((p) => p?.amount === price?.amount && p?.currency === price?.currency);
  // A variation that is sold in one unit and stocked in another has no count of its own.
  const counted = places.filter((id) => data.stockable !== false && (overrides.get(id)?.track_inventory ?? data.track_inventory ?? false));
  return {
    id: variation.id,
    reference: data.user_data || null,
    name: only && name === ONLY_VARIATION ? null : name,
    sku: data.sku?.trim() || null,
    barcode: data.upc?.trim() || null,
    price: same ? price : 'varies',
    counted: counted.length === 0 ? 'none' : counted.length === places.length ? 'all' : 'some',
    active: sold.length > 0,
  };
}

/** Sell something at these locations, or stop selling it there. Where else it is sold stays as it is. */
function place<T extends SquareCatalogObject>(object: T, locationIds: string[], sell: boolean): T {
  const others = (ids: string[] | undefined) => (ids ?? []).filter((id) => !locationIds.includes(id));
  if (object.present_at_all_locations === false) {
    return { ...object, present_at_location_ids: [...others(object.present_at_location_ids), ...(sell ? locationIds : [])] };
  }
  return { ...object, absent_at_location_ids: [...others(object.absent_at_location_ids), ...(sell ? [] : locationIds)] };
}

/** On a write, Square takes an id that begins with # as one to be made up, and `#…` elsewhere in the request as the same object. */
const NEW_ITEM = '#item';
const fresh = (type: string, id: string): SquareCatalogObject => ({ type, id, present_at_all_locations: false, present_at_location_ids: [] });

const escape = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\n', '<br>');

/** The object to write: what Square has now, with what OpenJim decides put over it. */
export function merge(current: SquareItem | undefined, input: SaveItemInput): SquareItem {
  const { locationIds } = input;
  const base: SquareItem = current ?? { ...fresh('ITEM', NEW_ITEM), item_data: { product_type: 'REGULAR' } };
  const { description, description_html: html, description_plaintext: plain, ...data } = base.item_data ?? {};
  const described = (plain ?? description)?.trim() || null;
  const asItWas = html != null ? { description_html: html } : description != null ? { description } : {};
  const text = described === input.description ? asItWas : { description_html: escape(input.description ?? '') };

  const variations = (data.variations ?? []).filter((v) => !v.is_deleted);
  for (const wanted of input.variants) {
    const index = variations.findIndex((v) => v.id === wanted.id);
    const merged = mergeVariation(index < 0 ? undefined : variations[index], base.id, input, wanted);
    if (index < 0) variations.push(merged);
    else variations[index] = merged;
  }
  const { updated_at: _, ...object } = place(base, locationIds, input.active);
  return {
    ...object,
    item_data: { ...data, ...text, name: input.name, ...(input.active && data.is_archived ? { is_archived: false } : {}), variations },
  };
}

function mergeVariation(current: SquareVariation | undefined, itemId: string, input: SaveItemInput, wanted: SaveItemInput['variants'][number]): SquareVariation {
  const { locationIds, counted } = input;
  const base: SquareVariation = current ?? { ...fresh('ITEM_VARIATION', `#${wanted.reference}`), item_variation_data: { item_id: itemId } };
  // A field that is left out is cleared.
  const { sku: _sku, upc: _upc, ...data } = base.item_variation_data ?? {};
  // A price or a way of counting of its own at one of these locations would win over what is written here.
  const overrides = (data.location_overrides ?? []).flatMap((override): SquareLocationOverride[] => {
    if (!locationIds.includes(override.location_id ?? '')) return [override];
    const { price_money: _price, pricing_type: _type, track_inventory: _track, ...rest } = override;
    return Object.keys(rest).length > 1 ? [rest] : [];
  });
  const { updated_at: _, ...object } = place(base, locationIds, wanted.active && input.active);
  return {
    ...object,
    item_variation_data: {
      ...data,
      name: wanted.name ?? ONLY_VARIATION,
      ...(wanted.sku ? { sku: wanted.sku } : {}),
      ...(wanted.barcode ? { upc: wanted.barcode } : {}),
      user_data: wanted.reference,
      pricing_type: 'FIXED_PRICING',
      price_money: wanted.price,
      track_inventory: counted,
      ...(data.location_overrides ? { location_overrides: overrides } : {}),
    },
  };
}
