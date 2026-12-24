import { and, eq, isNull, ne, or, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { refunds, saleReturnLines, saleReturns, sales } from '../../db/schema.js';

/** The sale at the till an invoice is for, if it is for one. */
export async function saleIdOf(tx: Tx, invoiceId: string): Promise<string | null> {
  const [sale] = await tx.select({ id: sales.id }).from(sales).where(eq(sales.invoiceId, invoiceId));
  return sale?.id ?? null;
}

/** How many of each invoice line have been brought back. A return whose refund was rejected did not happen. */
export async function returnedByLine(tx: Tx, invoiceId: string): Promise<Map<string, number>> {
  const rows = await tx
    .select({ lineId: saleReturnLines.invoiceLineId, quantity: sql<number>`sum(${saleReturnLines.quantity})::int` })
    .from(saleReturnLines)
    .innerJoin(saleReturns, eq(saleReturns.id, saleReturnLines.returnId))
    .innerJoin(sales, eq(sales.id, saleReturns.saleId))
    .leftJoin(refunds, eq(refunds.id, saleReturns.refundId))
    .where(and(eq(sales.invoiceId, invoiceId), or(isNull(refunds.id), ne(refunds.status, 'failed'))))
    .groupBy(saleReturnLines.invoiceLineId);
  return new Map(rows.map((r) => [r.lineId, r.quantity]));
}
