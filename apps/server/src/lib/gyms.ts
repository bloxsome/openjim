/** Few enough that the connections to the database are left to others too. */
const GYMS_AT_ONCE = 4;

/**
 * Go through work that waits for a payment provider: a few gyms at a time, and what belongs to one gym in the order given,
 * so that one whose provider is slow to answer takes up one of the places and not all. `handle` deals with its own failures.
 */
export async function byGym<T extends { orgId: string }>(items: T[], handle: (item: T) => Promise<void>): Promise<void> {
  const gyms = [...Map.groupBy(items, (i) => i.orgId).values()];
  await Promise.all(
    Array.from({ length: Math.min(GYMS_AT_ONCE, gyms.length) }, async () => {
      for (let mine = gyms.shift(); mine; mine = gyms.shift()) for (const item of mine) await handle(item);
    }),
  );
}
