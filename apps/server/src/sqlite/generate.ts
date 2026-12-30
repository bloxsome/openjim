/**
 * Writes the SQLite schema of the experiment, from a PostgreSQL database that has all migrations applied:
 *   DATABASE_URL=postgres://… pnpm --filter @openjim/server exec tsx src/sqlite/generate.ts
 * What SQLite cannot express is listed at the end of schema.sql or written by hand in triggers.sql.
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import pg from 'pg';

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const all = async (text: string, ...params: unknown[]): Promise<Record<string, any>[]> => (await client.query(text, params)).rows;

const UUID = "(lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))))";
const NOW = "(strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))";
const plain = (s: string) =>
  s
    .replace(/::(character varying|timestamp with time zone|double precision|[a-z]+)(\(\d+\))?(\[\])?/g, '')
    .replace(/= ANY \(ARRAY\[(.*?)\]\)/g, 'IN ($1)')
    .replace(/<> ALL \(ARRAY\[(.*?)\]\)/g, 'NOT IN ($1)')
    .replace(/\bcardinality\(/g, 'json_array_length(')
    .replace(/\bchar_length\(/g, 'length(')
    .replace(/\bnum_(non)?nulls\(([^)]*)\)/g, (_, non, list: string) => `(${list.split(', ').map((x) => `(${x} is ${non ? 'not ' : ''}null)`).join(' + ')})`);

const dropped: string[] = [];
const out: string[] = [];
const after: string[] = [];
const types: Record<string, Record<string, string>> = {};
const uniques: Record<string, string> = {};
/** Unique keys in which null equals null, and how SQLite has to say them. */
const nullKeys: Record<string, { keys: string; as: string }> = {};

const tables = await all("select oid::int, relname from pg_class where relkind = 'r' and relnamespace = 'public'::regnamespace and relname <> 'schema_migrations' order by oid");
for (const { oid, relname } of tables) {
  const columns = await all(
    `select a.attname as name, t.typname as type, a.attnotnull as required, a.attidentity as identity, pg_get_expr(d.adbin, d.adrelid) as fallback
     from pg_attribute a join pg_type t on t.oid = a.atttypid left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
     where a.attrelid = $1 and a.attnum > 0 and not a.attisdropped order by a.attnum`,
    oid,
  );
  types[relname] = Object.fromEntries(columns.map((c) => [c.name, c.type]));
  const identity = columns.find((c) => c.identity)?.name;
  const lines = columns.map((c) => {
    const type = ['bool', 'int2', 'int4', 'int8'].includes(c.type) ? 'integer' : 'text';
    if (c.name === identity) return `"${c.name}" integer primary key autoincrement`;
    let fallback: string | null = c.fallback;
    if (fallback) {
      fallback = plain(fallback).replaceAll('gen_random_uuid()', UUID).replace(/^(now|clock_timestamp)\(\)$/, NOW).replace(/^'\{\}'$/, "'[]'");
      if (/^replace/.test(fallback)) fallback = `(${fallback})`;
    }
    return `"${c.name}" ${type}${c.required ? ' not null' : ''}${fallback ? ` default ${fallback}` : ''}`;
  });
  for (const c of await all("select conname, contype, pg_get_constraintdef(oid) as def from pg_constraint where conrelid = $1 and contype in ('p', 'u', 'f', 'c') order by contype desc, conname", oid)) {
    if (c.contype === 'p' || c.contype === 'u') {
      const keys = /\((.*)\)/.exec(c.def)![1]!;
      uniques[keys.split(', ').map((k) => `${relname}.${k.replaceAll('"', '')}`).join(', ')] = c.conname;
      if (c.contype === 'p' && identity) continue;
      if (c.def.includes('NULLS NOT DISTINCT')) {
        // An index on expressions, so "on conflict (columns)" does not find it.
        const nullable = keys.split(', ').map((k) => (columns.find((x) => x.name === k)!.required ? k : `coalesce(${k}, '')`));
        nullKeys[relname] = { keys, as: nullable.join(', ') };
        after.push(`create unique index "${c.conname}" on "${relname}" (${nullable.join(', ')});`);
        continue;
      }
      lines.push(`constraint "${c.conname}" ${c.contype === 'p' ? 'primary key' : 'unique'} (${keys})`);
    } else if (c.contype === 'f') {
      const only = /ON DELETE SET NULL \((\w+)\)/.exec(c.def);
      const [, own, parent, theirs] = /FOREIGN KEY \((.*?)\) REFERENCES (\w+)\((.*?)\)/.exec(c.def)!;
      lines.push(`constraint "${c.conname}" ${c.def.replace(/ ON DELETE SET NULL \(\w+\)/, '')}`);
      // SQLite can only set all columns of a key to null, and org_id must stay.
      if (only) {
        const match = own!.split(', ').map((k, i) => `${k} = old.${theirs!.split(', ')[i]}`).join(' and ');
        after.push(`create trigger "${c.conname}_clear" before delete on "${parent}" begin update "${relname}" set ${only[1]} = null where ${match}; end;`);
      }
    } else if (/ ~ /.test(c.def)) dropped.push(`${relname}: ${c.def}`);
    else if (relname === 'payments' && c.def.includes('settled_at')) dropped.push(`${relname}: ${c.def} (the trigger that fills it runs after the row is written)`);
    else lines.push(`constraint "${c.conname}" ${plain(c.def)}`);
  }
  out.push(`create table "${relname}" (\n  ${lines.join(',\n  ')}\n) strict;`);
}
for (const { name, def } of await all(
  `select c.relname as name, pg_get_indexdef(i.indexrelid) as def from pg_index i join pg_class c on c.oid = i.indexrelid
   where c.relnamespace = 'public'::regnamespace and not exists (select 1 from pg_constraint k where k.conindid = i.indexrelid and k.contype in ('p', 'u', 'x')) order by 1`,
)) {
  if (def.includes('regexp_replace')) {
    dropped.push(def);
    continue;
  }
  const { found } = /ON public\.(?<found>\w+)/.exec(def)!.groups as { found: string };
  out.push(`${plain(def).replace('public.', '').replace('USING btree ', '').replace(/ INCLUDE \(.*?\)/, '')};`);
  if (def.includes('UNIQUE')) {
    const keys = /btree \(([\w, ]+)\)/.exec(def)?.[1];
    if (keys) uniques[keys.split(', ').map((k) => `${found}.${k}`).join(', ')] = name;
  }
}

// What seed_training() gives a new gym, taken from what it does here.
await client.query('begin');
const gym = randomUUID();
await client.query("insert into orgs (id, name, slug) values ($1, 'x', 'x')", [gym]);
await client.query('select seed_training($1)', [gym]);
const seed: Record<string, Record<string, unknown>[]> = {};
for (const table of Object.keys(types)) {
  if (!types[table]!.org_id) continue;
  const rows = await all(`select * from ${table} where org_id = $1`, gym);
  if (rows.length) seed[table] = rows.map(({ id: _id, org_id: _org, created_at: _at, ...rest }) => rest);
}
await client.query('rollback');

const tenants = (await all("select tablename, qual from pg_policies where cmd = 'ALL'")).map((p) => [p.tablename, p.tablename === 'orgs' ? 'id' : 'org_id']);
const here = (name: string) => new URL(name, import.meta.url);
writeFileSync(here('schema.sql'), `-- Written by generate.ts.\n${[...out, ...after].join('\n')}\n\n-- Left out:\n${dropped.map((d) => `-- ${d}`).join('\n')}\n`);
writeFileSync(here('catalog.json'), `${JSON.stringify({ types, uniques, nullKeys, tenants: Object.fromEntries(tenants), seed }, null, 1)}\n`);
await client.end();
console.log(`${tables.length} tables, ${dropped.length} checks left out`);
