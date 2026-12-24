import { SLOW_MOVER } from '@openjim/contracts';
import { sql } from 'drizzle-orm';
import { itemName } from '../retail/stock.js';
import { bucketIndex } from './range.js';
import { atLocations, column, currenciesOf, CURRENCY, metric, query, sum, type Figure, type ReportContext, type ReportDefinition, type Row } from './report.js';

/** What sales, refunds and returns of one product did on one day. Money is without sales tax, except `tax` itself. */
interface ProductDay {
  day: string;
  productId: string;
  product: string;
  currency: string;
  units: number;
  returned: number;
  uncosted: number;
  discount: number;
  sold: number;
  refunded: number;
  tax: number;
  /** What was sold less refunds of the units that had a cost price, and that cost. */
  costedNet: number;
  cost: number;
}

const localDay = (instant: ReturnType<typeof sql>) => sql`to_char(${instant} at time zone l.timezone, 'YYYY-MM-DD')`;

/**
 * A refund is divided over the lines it is for: with a return, over what was
 * brought back, and otherwise over the whole sale, in proportion to what was
 * paid. Rounding the running total makes the parts add up to the refund. The
 * tax in a part is that of its line, which a sale of goods with different
 * rates needs for a margin to come out at zero when all of it is returned.
 */
const productDays = (ctx: ReportContext): Promise<ProductDay[]> =>
  ctx.once('products', () =>
    query<ProductDay>(
      ctx.tx,
      sql`with sold as (
          select ${localDay(sql`s.created_at`)} as day, i.currency, il.variant_id, il.cost_amount is not null as costed, il.quantity as units, 0 as returned, il.discount_amount as discount,
            il.amount - il.tax_amount as sold, 0 as refunded, il.tax_amount as tax, coalesce(il.cost_amount::bigint * il.quantity, 0) as cost
          from sales s join locations l on l.id = s.location_id join invoices i on i.id = s.invoice_id and i.status <> 'void' join invoice_lines il on il.invoice_id = i.id
          where ${atLocations(ctx, sql`s.created_at`, sql`s.location_id`)}
        ), returned as (
          select ${localDay(sql`b.created_at`)} as day, i.currency, il.variant_id, il.cost_amount is not null as costed, 0 as units, bl.quantity as returned, 0 as discount,
            0 as sold, 0 as refunded, 0 as tax, case when bl.restocked then -coalesce(il.cost_amount::bigint * bl.quantity, 0) else 0 end as cost
          from sale_returns b join sales s on s.id = b.sale_id join locations l on l.id = s.location_id join invoices i on i.id = s.invoice_id and i.status <> 'void'
          join sale_return_lines bl on bl.return_id = b.id join invoice_lines il on il.id = bl.invoice_line_id
          left join refunds r on r.id = b.refund_id
          where r.status is distinct from 'failed' and ${atLocations(ctx, sql`b.created_at`, sql`s.location_id`)}
        ), shares as (
          select r.id, ${localDay(sql`r.created_at`)} as day, r.currency, r.amount as refund, il.variant_id, il.cost_amount is not null as costed, il.position, il.amount, il.tax_amount,
            case when b.id is null then il.amount else il.amount::numeric * bl.quantity / il.quantity end as weight
          from refunds r join payments p on p.id = r.payment_id join sales s on s.invoice_id = p.invoice_id join locations l on l.id = s.location_id
          join invoices i on i.id = s.invoice_id and i.status <> 'void' join invoice_lines il on il.invoice_id = i.id
          left join sale_returns b on b.refund_id = r.id left join sale_return_lines bl on bl.return_id = b.id and bl.invoice_line_id = il.id
          where r.status <> 'failed' and (b.id is null or bl.return_id is not null) and ${atLocations(ctx, sql`r.created_at`, sql`s.location_id`)}
        ), running as (
          select *, sum(weight) over (partition by id order by position) as upto, sum(weight) over (partition by id) as total from shares
        ), parts as (
          select *, round(refund * upto / total) - round(refund * (upto - weight) / total) as part from running where amount <> 0
        ), refunded as (
          select day, currency, variant_id, costed, 0 as units, 0 as returned, 0 as discount, 0 as sold, part - round(part * tax_amount / amount) as refunded,
            -round(part * tax_amount / amount) as tax, 0 as cost
          from parts
        )
        select x.day, p.id as "productId", p.name as product, x.currency, sum(x.units)::int as units, sum(x.returned)::int as returned,
          coalesce(sum(x.units) filter (where not x.costed), 0)::int as uncosted, sum(x.discount)::float8 as discount, sum(x.sold)::float8 as sold, sum(x.refunded)::float8 as refunded,
          sum(x.tax)::float8 as tax, coalesce(sum(x.sold - x.refunded) filter (where x.costed), 0)::float8 as "costedNet", sum(x.cost)::float8 as cost
        from (select * from sold union all select * from returned union all select * from refunded) x
        join product_variants v on v.id = x.variant_id join products p on p.id = v.product_id
        group by 1, 2, 3, 4`,
    ),
  );

function totals(days: ProductDay[]) {
  const [sold, refunded, costedNet, cost] = [sum(days, (d) => d.sold), sum(days, (d) => d.refunded), sum(days, (d) => d.costedNet), sum(days, (d) => d.cost)];
  const units = sum(days, (d) => d.units);
  const uncosted = sum(days, (d) => d.uncosted);
  // Nothing at all had a cost price: the margin is not zero, but not known. Refunds alone can bring one, too.
  const known = units > uncosted || costedNet !== 0 || cost !== 0;
  return {
    units_sold: units,
    units_returned: sum(days, (d) => d.returned),
    units_without_cost: uncosted,
    shop_sold: sold,
    shop_discount: sum(days, (d) => d.discount),
    shop_refunded: refunded,
    shop_net: sold - refunded,
    shop_tax: sum(days, (d) => d.tax),
    shop_cost: known ? cost : null,
    margin: known ? costedNet - cost : null,
    margin_rate: known && costedNet > 0 ? (costedNet - cost) / costedNet : null,
  };
}

interface StockItem {
  product: string;
  size: string | null;
  color: string | null;
  currency: string;
  onHand: number;
  price: number;
  cost: number | null;
  sold: number;
  lastSold: string | null;
  settled: boolean;
}

/** What is on hand now at the chosen locations, and how it has been selling. Sales that were called off have put their stock back. */
const stockItems = (ctx: ReportContext): Promise<StockItem[]> =>
  ctx.shared('stock', () => {
    const since = sql`${ctx.now.toISOString()}::timestamptz - make_interval(days => ${SLOW_MOVER.days})`;
    return query<StockItem>(
      ctx.tx,
      sql`select p.name as product, v.size, v.color, p.currency, m.on_hand as "onHand", v.price_amount as price, v.cost_amount as cost, greatest(m.sold, 0) as sold, m.last_sold as "lastSold", m.settled
        from (
          select m.variant_id, sum(m.quantity)::int as on_hand, coalesce(-sum(m.quantity) filter (where m.sale_id is not null and m.created_at >= ${since}), 0)::int as sold,
            to_char(max(m.created_at at time zone l.timezone) filter (where m.kind = 'sold'), 'YYYY-MM-DD') as last_sold, min(m.created_at) < ${since} as settled
          from stock_movements m join locations l on l.id = m.location_id
          where m.location_id = any(${sql.param(ctx.locations.map((l) => l.id))}::uuid[]) group by m.variant_id
        ) m join product_variants v on v.id = m.variant_id join products p on p.id = v.product_id
        where p.track_stock and m.on_hand <> 0
        order by p.name, p.id, v.position`,
    );
  });

const atCost = (i: StockItem) => (i.cost === null ? null : Math.max(i.onHand, 0) * i.cost);
const atPrice = (i: StockItem) => Math.max(i.onHand, 0) * i.price;

const seesMoney = (ctx: ReportContext) => ctx.can('report.money');

/** One table for each currency, or for someone who may not see money one with only the numbers of units. */
const byCurrency = <T extends { currency: string }, R>(ctx: ReportContext, rows: T[], each: (own: T[], currency?: string) => R[]): R[] =>
  seesMoney(ctx) ? currenciesOf(rows).flatMap((currency) => each(rows.filter((r) => r.currency === currency), currency)) : rows.length ? each(rows) : [];

/** Leaves the money out of a row for someone who may not see it. */
const allowed = (ctx: ReportContext, money: Row, currency: string | undefined): Row => (seesMoney(ctx) ? { ...money, currency: currency! } : {});

export const shopReport: ReportDefinition = {
  headline: [],

  async figures(ctx) {
    const days = await productDays(ctx);
    const { units_sold, units_returned } = totals(days);
    const figures: Figure[] = [{ metric: 'units_sold', value: units_sold }, { metric: 'units_returned', value: units_returned }];
    if (!seesMoney(ctx)) return figures;
    for (const currency of currenciesOf(days)) {
      const { shop_net, shop_refunded, margin, margin_rate } = totals(days.filter((d) => d.currency === currency));
      figures.push(
        { metric: 'shop_net', currency, value: shop_net },
        { metric: 'shop_refunded', currency, value: shop_refunded },
        { metric: 'margin', currency, value: margin },
        { metric: 'margin_rate', currency, value: margin_rate },
      );
    }
    const stock = await stockItems(ctx);
    for (const currency of currenciesOf(stock)) {
      const own = stock.filter((i) => i.currency === currency);
      if (own.some((i) => i.cost !== null)) figures.push({ metric: 'stock_cost', currency, value: sum(own, (i) => atCost(i) ?? 0), now: true });
      figures.push({ metric: 'stock_price', currency, value: sum(own, atPrice), now: true });
    }
    return figures;
  },

  sections: {
    async over_time(ctx) {
      const at = bucketIndex(ctx.buckets);
      const money = seesMoney(ctx);
      return {
        title: 'Sales over time',
        note: null,
        chart: { type: 'columns', y: [money ? 'shop_net' : 'units_sold'] },
        columns: [
          column('date', 'From', 'date'), ...(money ? [CURRENCY] : []), metric('units_sold'), metric('units_returned'),
          ...(money ? [metric('shop_sold'), metric('shop_refunded'), metric('shop_net'), metric('margin')] : []),
        ],
        rows: byCurrency(ctx, await productDays(ctx), (days, currency) => {
          const own = Map.groupBy(days, (d) => at(d.day));
          return ctx.buckets.map((bucket, i) => {
            const { units_sold, units_returned, shop_sold, shop_refunded, shop_net, margin } = totals(own.get(i) ?? []);
            return { date: bucket.from, units_sold, units_returned, ...allowed(ctx, { shop_sold, shop_refunded, shop_net, margin }, currency) };
          });
        }),
      };
    },

    async products(ctx) {
      const money = seesMoney(ctx);
      return {
        title: 'Sales by product',
        note: null,
        chart: { type: 'bars', y: [money ? 'shop_net' : 'units_sold'] },
        columns: [
          column('product', 'Product'), ...(money ? [CURRENCY] : []), metric('units_sold'), metric('units_returned'),
          ...(money ? [metric('shop_net'), metric('shop_discount'), metric('shop_refunded'), metric('shop_tax')] : []),
        ],
        rows: byCurrency(ctx, await productDays(ctx), (days, currency) =>
          [...Map.groupBy(days, (d) => d.productId).values()]
            .map((own) => ({ product: own[0]!.product, ...totals(own) }))
            .sort((a, b) => (money ? b.shop_net - a.shop_net : 0) || b.units_sold - a.units_sold || a.product.localeCompare(b.product))
            .map(({ product, units_sold, units_returned, shop_net, shop_discount, shop_refunded, shop_tax }) => ({
              product, units_sold, units_returned, ...allowed(ctx, { shop_net, shop_discount, shop_refunded, shop_tax }, currency),
            })),
        ),
      };
    },

    async margins(ctx) {
      if (!seesMoney(ctx)) return undefined;
      return {
        title: 'Margin by product',
        note: 'Set the cost of a product under Shop, Products. It counts for sales from then on.',
        chart: { type: 'bars', y: ['margin'] },
        columns: [column('product', 'Product'), CURRENCY, metric('margin'), metric('margin_rate'), metric('shop_net'), metric('shop_cost'), metric('units_without_cost')],
        rows: byCurrency(ctx, await productDays(ctx), (days, currency) =>
          [...Map.groupBy(days, (d) => d.productId).values()]
            .map((own) => ({ product: own[0]!.product, currency: currency!, ...totals(own) }))
            .sort((a, b) => (b.margin ?? -Infinity) - (a.margin ?? -Infinity) || a.product.localeCompare(b.product))
            .map(({ product, currency, margin, margin_rate, shop_net, shop_cost, units_without_cost }) => ({ product, currency, margin, margin_rate, shop_net, shop_cost, units_without_cost })),
        ),
      };
    },

    async stock(ctx) {
      const money = seesMoney(ctx);
      return {
        title: 'Stock on hand',
        note: 'As of now, whatever period is chosen. Products whose stock is not counted are left out.',
        chart: { type: 'bars', y: [money ? 'stock_price' : 'on_hand'] },
        columns: [
          column('item', 'Product'), ...(money ? [CURRENCY] : []), column('on_hand', 'On hand', 'count', 'Below zero when more was sold than the stock said there was.'),
          ...(money ? [metric('stock_price'), metric('stock_cost')] : []),
        ],
        rows: byCurrency(ctx, await stockItems(ctx), (items, currency) =>
          items
            .toSorted((a, b) => (money ? atPrice(b) - atPrice(a) : b.onHand - a.onHand))
            .map((i) => ({ item: itemName(i.product, i), on_hand: i.onHand, ...allowed(ctx, { stock_price: atPrice(i), stock_cost: atCost(i) }, currency) })),
        ),
      };
    },

    async slow(ctx) {
      const money = seesMoney(ctx);
      const slow = (await stockItems(ctx)).filter((i) => i.settled && i.onHand > 0 && (i.onHand / Math.max(i.sold, 0.001)) * SLOW_MOVER.days > SLOW_MOVER.lastsDays);
      return {
        title: 'Slow movers',
        note:
          `In stock for more than ${SLOW_MOVER.days} days, and at the pace of the last ${SLOW_MOVER.days} days what is left would last longer than ${SLOW_MOVER.lastsDays} days. ` +
          'As of now, whatever period is chosen.',
        chart: null,
        columns: [
          column('item', 'Product'), ...(money ? [CURRENCY] : []), column('on_hand', 'On hand', 'count'), column('sold', `Sold in ${SLOW_MOVER.days} days`, 'count', 'Units sold minus units put back on the shelf.'),
          column('last_sold', 'Last sold', 'date'), ...(money ? [metric('stock_price'), metric('stock_cost')] : []),
        ],
        rows: byCurrency(ctx, slow, (items, currency) =>
          items
            .toSorted((a, b) => a.sold / a.onHand - b.sold / b.onHand || (money ? atPrice(b) - atPrice(a) : b.onHand - a.onHand))
            .map((i) => ({ item: itemName(i.product, i), on_hand: i.onHand, sold: i.sold, last_sold: i.lastSold, ...allowed(ctx, { stock_price: atPrice(i), stock_cost: atCost(i) }, currency) })),
        ),
      };
    },
  },
};
