import catalog from './catalog.json' with { type: 'json' };

/**
 * Turns the PostgreSQL the modules write by hand into SQLite's, and keeps each gym's rows to itself.
 *
 * This is the scaffold of the experiment, not a proposal: it lets the modules and their tests run unchanged, and
 * `used` counts what a real port would have to write differently. Queries Drizzle builds need none of it but the
 * tenant rule.
 */
export const used = new Map<string, number>();
const note = (rule: string) => void used.set(rule, (used.get(rule) ?? 0) + 1);

export interface Translated {
  sql: string;
  /** Places in the statement for what is only known when it runs, after the caller's own parameters. */
  extras: Array<'org' | 'now' | 'clock'>;
  /** How many parameters the statement still has: SQLite refuses more than it has places for. */
  places: number;
  /** Columns of the answer that SQLite gives as 0 and 1, or as text holding JSON. */
  decode: Array<'bool' | 'json' | undefined>;
  writes: boolean;
}

const TOKEN = /'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\s+|\$\d+|\?|::|->>|->|<=|>=|<>|!=|\|\||[A-Za-z_][\w]*|\d+(?:\.\d+)?|./gs;
const UUID = "lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))";
const FORMAT = "'%Y-%m-%dT%H:%M:%f000Z'";
const tenants = catalog.tenants as Record<string, string>;
const nullKeys = catalog.nullKeys as Record<string, { keys: string; as: string }>;
const blank = (t: string | undefined) => t !== undefined && /^(\s+|--.*)$/s.test(t);
const bare = (t: string | undefined) => (t?.startsWith('"') ? t.slice(1, -1) : t);

/** The index of the parenthesis that closes the one at `open`. */
function closing(tokens: string[], open: number): number {
  for (let i = open, depth = 0; i < tokens.length; i++) {
    if (tokens[i] === '(') depth += 1;
    else if (tokens[i] === ')' && --depth === 0) return i;
  }
  throw new Error('Unbalanced parentheses');
}
/** Where the value that ends just before `end` begins: a name, a literal, a call or something in parentheses. */
function operand(tokens: string[], end: number): number {
  let i = end - 1;
  while (blank(tokens[i])) i -= 1;
  if (tokens[i] === ')') {
    for (let depth = 0; ; i--) {
      if (tokens[i] === ')') depth += 1;
      else if (tokens[i] === '(' && --depth === 0) break;
    }
    if (/^[a-z_]\w*$/i.test(tokens[i - 1] ?? '') && !/^(and|or|not|in|select|where|then|else|when|on|by)$/i.test(tokens[i - 1]!)) i -= 1;
  }
  while (tokens[i - 1] === '.') i -= 2;
  return i;
}
const next = (tokens: string[], i: number) => {
  do i += 1;
  while (blank(tokens[i]));
  return i;
};
/** What stands between commas at the top, from `start` to `end`. */
function items(tokens: string[], start: number, end: number): string[][] {
  const found: string[][] = [[]];
  for (let i = start, depth = 0; i < end; i++) {
    const t = tokens[i]!;
    if (t === '(' || t === '[') depth += 1;
    if (t === ')' || t === ']') depth -= 1;
    if (t === ',' && depth === 0) found.push([]);
    else found.at(-1)!.push(t);
  }
  return found;
}

const cache = new Map<string, Translated>();
export function translate(text: string, scoped: boolean): Translated {
  const key = `${scoped ? 1 : 0}${text}`;
  let done = cache.get(key);
  if (!done) cache.set(key, (done = work(text, scoped)));
  return done;
}

function work(text: string, scoped: boolean): Translated {
  const tokens = text.match(TOKEN) ?? [];
  const extras: Translated['extras'] = [];
  // Number the parameters: some are said twice below, and more come after them.
  let count = 0;
  for (const [i, t] of tokens.entries()) {
    if (t === '?') tokens[i] = `?${++count}`;
    else if (/^\$\d+$/.test(t)) {
      tokens[i] = `?${t.slice(1)}`;
      count = Math.max(count, Number(t.slice(1)));
    }
  }
  const extra = (what: Translated['extras'][number]) => {
    if (!extras.includes(what)) extras.push(what);
    return `?${count + extras.indexOf(what) + 1}`;
  };
  const replace = (from: number, to: number, ...by: string[]) => void tokens.splice(from, to - from, ...by);

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!.toLowerCase();
    if (t === '::') {
      // cast
      const type = tokens[i + 1]!.toLowerCase();
      let end = i + 2;
      if (tokens[end] === '(') end = closing(tokens, end) + 1;
      if (tokens[end] === '[') end += 2;
      note(`cast to ${type}`);
      if (type === 'date') {
        const start = operand(tokens, i);
        replace(i, end, ')');
        replace(start, start, 'date', '(');
        i += 1;
      } else if (type === 'interval') {
        const start = operand(tokens, i);
        const by = tokens.slice(start, i).join('');
        replace(start, end, `\u0001${by}`);
        i = start;
      } else if (['int', 'integer', 'bigint', 'numeric'].includes(type) && tokens[operand(tokens, i)] === '(') {
        replace(i, end);
        i -= 1;
      } else {
        replace(i, end);
        i -= 1;
      }
    } else if ((t === 'now' || t === 'clock_timestamp') && tokens[i + 1] === '(') {
      note(`${t}()`);
      replace(i, i + 3, extra(t === 'now' ? 'now' : 'clock'));
    } else if (t === 'gen_random_uuid') {
      note('gen_random_uuid()');
      replace(i, i + 3, `(${UUID})`);
    } else if (t === 'interval' && tokens[next(tokens, i)]?.startsWith("'")) {
      note('interval');
      replace(i, next(tokens, i));
      tokens[i] = `\u0001${tokens[i]}`;
    } else if (t === 'ilike') {
      note('ilike');
      tokens[i] = 'like';
    } else if (t === 'greatest' || t === 'least') {
      note(t);
      tokens[i] = t === 'greatest' ? 'max' : 'min';
    } else if (/^jsonb?_agg$/.test(t)) {
      note('json_agg');
      tokens[i] = 'json_group_array';
    } else if (/^jsonb?_build_object$/.test(t)) {
      note('json_build_object');
      tokens[i] = 'json_object';
    } else if (t === 'any' && tokens[i - 2] === '=' && tokens[i + 1] === '(') {
      note('= any(list)');
      const end = closing(tokens, i + 1);
      if (!/^select$/i.test(tokens[next(tokens, i + 1)]!)) {
        tokens[end] = '))';
        tokens[i + 1] = '(select value from json_each(';
      }
      tokens[i] = '';
      tokens[i - 2] = 'in';
    } else if (t === 'pg_advisory_xact_lock') {
      note('advisory lock');
      replace(i, closing(tokens, i + 1) + 1, '1');
    } else if (t === 'for' && /^(update|share|no|key)$/i.test(tokens[next(tokens, i)] ?? '')) {
      note('row lock');
      let end = i;
      while (end < tokens.length && (blank(tokens[end]) || /^(for|update|share|no|key|skip|locked|nowait|of|[a-z])$/i.test(tokens[end]!))) end += 1;
      replace(i, end);
    } else if (t === 'set_config' && tokens[i + 1] === '(') {
      note('set_config');
      replace(i, closing(tokens, i + 1) + 1, '1');
    } else if (t === 'left' || t === 'right' || t === 'starts_with' || t === 'array_remove' || t === 'array_position' || t === 'regexp_replace' || t === 'app_reachable_by_push') {
      if (tokens[i + 1] !== '(') continue;
      note(t);
      const end = closing(tokens, i + 1);
      // The parts are looked at again, as they may hold more to translate.
      const [a = '', b = ''] = items(tokens, i + 2, end).map((x) => x.join('').trim());
      const by = {
        left: `substr(${a}, 1, ${b})`,
        right: `substr(${a}, -(${b}))`,
        starts_with: `(substr(${a}, 1, length(${b})) = ${b})`,
        array_remove: `(select json_group_array(value) from json_each(${a}) where value <> ${b})`,
        array_position: `(select key from json_each(${a.replace(/^array\[(.*)\]$/is, 'json_array($1)')}) where value = ${b})`,
        regexp_replace: [' ', '-', '(', ')', '+', '.', '/'].reduce((inner, c) => `replace(${inner}, '${c}', '')`, a),
        app_reachable_by_push: `(exists (select 1 from push_devices d join sessions s on s.id = d.session_id where d.user_id = ${a} and d.service = ${b} and s.expires_at > now())
          and (exists (select 1 from people where org_id = ${extra('org')} and user_id = ${a}) or exists (select 1 from org_members where org_id = ${extra('org')} and user_id = ${a})))`,
      }[t];
      replace(i, end + 1, ...(by.match(TOKEN) ?? []).flatMap((x, at, all) => (all[at - 1] === '?' ? [] : x === '?' ? [`?${all[at + 1]}`] : [x])));
    } else if ((t === '@' && tokens[i + 1] === '>') || (t === '<' && tokens[i + 1] === '@')) {
      note(t === '@' ? '@>' : '<@');
      const start = operand(tokens, i);
      const from = next(tokens, i + 1);
      let end = tokens[from] === '(' ? closing(tokens, from) + 1 : from + 1;
      while (tokens[end] === '.') end += 2;
      const sides = [tokens.slice(start, i).join(''), tokens.slice(from, end).join('')];
      const [all, part] = t === '@' ? sides : sides.toReversed();
      replace(start, end, `(not exists (select value from json_each(${part}) except select value from json_each(${all})))`);
      i = start;
    } else if (t === 'generate_series') {
      note('generate_series');
      const end = closing(tokens, i + 1);
      const [from, to] = items(tokens, i + 2, end).map((x) => x.join(''));
      const named = next(tokens, end);
      const alias = /^[a-z]$/i.test(tokens[named] ?? '') ? tokens[named]! : 'n';
      replace(i, end + 1, `(with recursive s(${alias}) as (select ${from} union all select ${alias} + 1 from s where ${alias} < ${to}) select * from s)`);
    } else if (t === 'to_char') {
      note('to_char');
      const end = closing(tokens, i + 1);
      const inside = tokens.slice(i + 2, end).join('');
      const match = /^(.*?)\s+at time zone 'UTC',\s*'YYYY-MM-DD"T"HH24:MI:SS\.MS"Z"'$/s.exec(inside);
      if (match) replace(i, end + 1, `(substr(${match[1]}, 1, 23) || 'Z')`);
    }
  }
  // Times moved by an interval, once it is known where the intervals are.
  for (let i = 0; i < tokens.length; i++) {
    if (!tokens[i]!.startsWith('\u0001')) continue;
    let sign = i - 1;
    while (blank(tokens[sign])) sign -= 1;
    const start = operand(tokens, sign);
    const amount = tokens[i]!.slice(1);
    const by = tokens[sign] === '-' ? `'-' || ${amount}` : amount;
    const value = tokens.slice(start, sign).join('').trim();
    replace(start, i + 1, `strftime(${FORMAT}, ${value}, ${by})`);
    i = start;
  }

  const first = tokens.findIndex((t) => !blank(t));
  const verb = tokens[first]!.toLowerCase();
  if (verb === 'insert') {
    const key = nullKeys[bare(tokens[next(tokens, next(tokens, first))])!];
    const at = tokens.findIndex((t, i) => t.toLowerCase() === 'conflict' && /^on$/i.test(tokens[i - 2] ?? ''));
    const open = at < 0 ? -1 : next(tokens, at);
    if (key && tokens[open] === '(' && tokens.slice(open + 1, closing(tokens, open)).join('').replaceAll('"', '').replaceAll(/\w+\./g, '').replaceAll(/\s*,\s*/g, ', ') === key.keys) {
      note('null equals null in a unique key');
      replace(open, closing(tokens, open) + 1, `(${key.as})`);
    }
  }
  if (scoped) scope(tokens, first, verb, extra);
  const places = Math.max(0, ...(tokens.join('').replace(/'(?:[^']|'')*'/g, '').match(/\?\d+/g) ?? []).map((m) => Number(m.slice(1))));
  return { sql: tokens.join(''), extras, places, decode: decoding(tokens, verb), writes: verb !== 'select' };
}

/** Row-level security: every table that is read is cut down to the gym's own rows, and only those are changed. */
function scope(tokens: string[], first: number, verb: string, extra: (what: 'org') => string) {
  const wrap = (i: number) => {
    const table = bare(tokens[i])!;
    const column = tenants[table];
    if (!column || tokens[i + 1] === '(' || tokens[i + 1] === '.') return;
    const after = next(tokens, i);
    const named = tokens[after] !== undefined && /^("|[a-z_])/i.test(tokens[after]!) && !/^(on|where|join|left|inner|cross|full|order|group|limit|union|having|using|set|natural|returning|except|intersect|offset|window)$/i.test(tokens[after]!);
    tokens[i] = `(select * from "${table}" where "${column}" = ${extra('org')})${named ? '' : ` as "${table}"`}`;
  };
  const list = (i: number) => {
    // from a, b: only the first and what is joined to it occur in the modules.
    if (tokens[i] !== '(') wrap(i);
  };
  const start = verb === 'select' || verb === 'with' ? first : first + 1;
  let target: string | undefined;
  if (verb === 'update') target = bare(tokens[next(tokens, first)]);
  if (verb === 'delete') target = bare(tokens[next(tokens, next(tokens, first))]);
  let skipFrom = verb === 'delete';
  for (let i = start; i < tokens.length; i++) {
    const t = tokens[i]!.toLowerCase();
    if (t !== 'from' && t !== 'join') continue;
    if (skipFrom) {
      skipFrom = false;
      continue;
    }
    // "is distinct from", "trim(both from …)"
    let before = i - 1;
    while (blank(tokens[before])) before -= 1;
    if (tokens[before]?.toLowerCase() === 'distinct') continue;
    list(next(tokens, i));
  }
  if (!target || !tenants[target]) return;
  const rule = `"${target}"."${tenants[target]}" = ${extra('org')}`;
  let where = -1;
  let end = tokens.length;
  for (let i = first, depth = 0; i < tokens.length; i++) {
    const t = tokens[i]!.toLowerCase();
    if (t === '(') depth += 1;
    if (t === ')') depth -= 1;
    if (depth === 0 && t === 'where') where = i;
    if (depth === 0 && t === 'returning') end = i;
  }
  if (where < 0) tokens.splice(end, 0, ` where ${rule} `);
  else {
    tokens.splice(end, 0, ') ');
    tokens[where] = `where ${rule} and (`;
  }
}

/** Which columns of the answer hold a truth or JSON rather than a number or text. */
function decoding(tokens: string[], verb: string): Translated['decode'] {
  let start = -1;
  let end = tokens.length;
  for (let i = 0, depth = 0; i < tokens.length; i++) {
    const t = tokens[i]!.toLowerCase();
    if (t === '(') depth += 1;
    if (t === ')') depth -= 1;
    if (depth) continue;
    if (start < 0 && t === (verb === 'select' || verb === 'with' ? 'select' : 'returning')) start = i + 1;
    else if (start >= 0 && t === 'from' && !/distinct\s*$/i.test(tokens.slice(start, i).join(''))) {
      end = i;
      break;
    }
  }
  if (start < 0) return [];
  return items(tokens, start, end).map((item) => {
    const words = item.filter((t) => !blank(t)).map((t) => t.toLowerCase());
    if (/^(json_group_array|json_object|coalesce\(json_group_array|\(+select(coalesce\()?(json_group_array|json_object))/.test(words.slice(0, 6).join(''))) return 'json';
    if (words[0] === 'exists' || words[0] === 'not') return 'bool';
    let depth = 0;
    let truth = false;
    let cased = 0;
    for (const w of words) {
      if (w === '(') depth += 1;
      else if (w === ')') depth -= 1;
      else if (w === 'case') cased += 1;
      else if (w === 'end') cased -= 1;
      else if (!depth && !cased && /^(=|<>|<|>|<=|>=|and|or|is|in|like)$/.test(w)) truth = true;
    }
    return truth ? 'bool' : undefined;
  });
}

const constraints = catalog.uniques as Record<string, string>;
/** An error of SQLite as PostgreSQL would have numbered it, which is what lib/pg.ts goes by. */
export function numbered(err: unknown, statement: string): unknown {
  const message = err instanceof Error ? err.message : String(err);
  const as = (code: string, constraint?: string) => Object.assign(new Error(message, { cause: err }), { code, constraint });
  if (/OJ001/.test(message)) return as('OJ001');
  if (/23P01/.test(message)) return as('23P01');
  if (/FOREIGN KEY constraint failed/.test(message)) return as('23503');
  if (/CHECK constraint failed/.test(message)) return as('23514');
  if (/NOT NULL constraint failed/.test(message)) return as('23502');
  const unique = /UNIQUE constraint failed: (?:index '(\w+)'|([\w., ]+))/.exec(message);
  if (unique) return as('23505', unique[1] ?? constraints[unique[2]!.trim()]);
  return Object.assign(new Error(`${message} in: ${statement}`, { cause: err }), { code: 'SQLITE' });
}
