/**
 * Stands in for drizzle-orm/pg-core, so that db/schema.ts and the modules describe SQLite tables without being
 * changed. Times are text in UTC with six decimals, which sorts as it reads; lists and objects are JSON.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { customType, integer as sqliteInteger, SQLiteSelectBase, sqliteTable, text as sqliteText } from 'drizzle-orm/sqlite-core';
import { isoMicros } from './time.js';

export { alias, primaryKey, unionAll } from 'drizzle-orm/sqlite-core';
export const pgTable = sqliteTable;

const json = customType<{ data: unknown; driverData: string }>({
  dataType: () => 'text',
  toDriver: (value) => JSON.stringify(value),
  fromDriver: (value) => JSON.parse(value),
});
const time = customType<{ data: Date; driverData: string }>({
  dataType: () => 'text',
  toDriver: (value) => isoMicros(value),
  fromDriver: (value) => new Date(value),
});

const add = <B extends object, M extends object>(builder: B, methods: M): B & M => Object.assign(builder, methods);
const listable = <B extends object>(name: string, builder: B) => add(builder, { array: () => json(name) });

export const text = (name: string, config: object = {}) => listable(name, sqliteText(name, config));
export const char = text;
export const date = (name: string) => sqliteText(name);
export const uuid = (name: string) => {
  const builder = listable(name, sqliteText(name));
  return add(builder, { defaultRandom: () => builder.$defaultFn(() => randomUUID()) });
};
export const integer = (name: string) => sqliteInteger(name);
export const smallint = (name: string) => listable(name, sqliteInteger(name));
export const bigint = (name: string) => {
  const builder = sqliteInteger(name);
  // Left out of an insert, SQLite counts on by itself, as it does for null.
  return add(builder, { generatedAlwaysAsIdentity: () => builder });
};
export const boolean = (name: string) => sqliteInteger(name, { mode: 'boolean' });
export const jsonb = (name: string) => json(name);
export const timestamp = (name: string) => {
  const builder = time(name);
  return add(builder, { defaultNow: () => builder.default(sql`now()`) });
};

// Whoever is in a transaction is alone (see client.ts), so there is nothing to lock.
Object.assign(SQLiteSelectBase.prototype, {
  for(this: unknown) {
    return this;
  },
});
