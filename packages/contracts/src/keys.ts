/**
 * The keys of a catalogue that is written out in this package, in the order it lists them.
 * `Object.keys` promises only strings, and not that there is a first one, which `z.enum` and a database column ask for.
 */
export function keysOf<K extends string>(catalogue: Readonly<Record<K, unknown>>): [K, ...K[]] {
  return Object.keys(catalogue) as [K, ...K[]];
}
