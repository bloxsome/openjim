import type { FastifyDynamicSwaggerOptions } from '@fastify/swagger';
import { api } from '@openjim/contracts';
import { jsonSchemaTransform, jsonSchemaTransformObject } from 'fastify-type-provider-zod';
import { z } from 'zod';

const REF = '#/components/schemas/';

// Every schema of the contracts goes into the document once, under the name it is exported by. A query is left out: it is
// taken apart into parameters, which cannot refer to it.
for (const [name, schema] of Object.entries(api)) {
  if (schema instanceof z.ZodType && !name.endsWith('Query')) z.globalRegistry.add(schema, { ...z.globalRegistry.get(schema), id: name });
}

type Node = Record<string, unknown>;

/** A copy in which `change` has replaced each object, the innermost first. */
function rewrite(value: unknown, change: (node: Node) => Node): unknown {
  if (Array.isArray(value)) return value.map((v) => rewrite(v, change));
  if (value === null || typeof value !== 'object') return value;
  return change(Object.fromEntries(Object.entries(value).map(([key, v]) => [key, rewrite(v, change)])));
}

const refOf = (node: Node) => (typeof node.$ref === 'string' && node.$ref.startsWith(REF) ? node.$ref.slice(REF.length) : undefined);

/** OpenAPI 3.0 heeds `nullable` only beside a `type`, so without one "or null" becomes a choice of its own. */
const nullAsChoice = (node: Node): Node => {
  if (node.nullable !== true || node.type) return node;
  const { nullable: _, allOf, ...rest } = node;
  const none = { type: 'string', nullable: true, enum: [null] };
  if (Array.isArray(allOf)) return { ...rest, anyOf: [...allOf, none] };
  for (const choice of ['oneOf', 'anyOf']) {
    if (Array.isArray(rest[choice])) return { ...rest, [choice]: [...rest[choice], none] };
  }
  return node;
};

/** What a route answers when it refuses, which is the same everywhere. */
const REFUSAL = { description: 'Refused; the message says why', content: { 'application/json': { schema: { $ref: `${REF}ErrorResponse` } } } };
const shareRefusal = (node: Node): Node => {
  const schema = (node as { content?: Record<string, { schema?: Node }> }).content?.['application/json']?.schema;
  return node.description && schema && refOf(schema) === 'ErrorResponse' ? { $ref: '#/components/responses/Refusal' } : node;
};

/** The names used in `value`, and in what those stand for. */
function namesIn(value: unknown, schemas: Node, found = new Set<string>()): Set<string> {
  rewrite(value, (node) => {
    const name = refOf(node);
    if (name && !found.has(name)) {
      found.add(name);
      namesIn(schemas[name], schemas, found);
    }
    return node;
  });
  return found;
}

/**
 * The library describes every schema twice: as what the API gives (`Plan`) and as what it takes (`PlanInput`), for these can
 * differ, as where something has a default. Keeps what is in use, and the second name only where both are and do differ.
 */
function tidy<T extends object>(document: T): T {
  const doc = rewrite(document, nullAsChoice) as Node & { paths: Node; components: { schemas: Node } };
  const { schemas } = doc.components;
  const used = namesIn(doc.paths, schemas);
  const inputs = new Set(Object.keys(api).map((name) => `${name}Input`));
  const plain = (name: string) => name.slice(0, -'Input'.length);
  const renamed = new Set([...used].filter((name) => inputs.has(name)));
  const rename = (value: unknown) =>
    rewrite(value, (node) => {
      const name = refOf(node);
      return name && renamed.has(name) ? { ...node, $ref: REF + plain(name) } : node;
    });
  // One that keeps its second name makes whatever refers to it differ too, so this goes on until nothing changes.
  for (let before = -1; before !== renamed.size; ) {
    before = renamed.size;
    for (const name of renamed) {
      if (used.has(plain(name)) && JSON.stringify(rename(schemas[name])) !== JSON.stringify(rename(schemas[plain(name)]))) renamed.delete(name);
    }
  }
  const kept = [...used].map((name) => [renamed.has(name) ? plain(name) : name, rename(schemas[name])] as const);
  const sorted = Object.fromEntries(kept.sort(([a], [b]) => (a < b ? -1 : 1)));
  const paths = rewrite(rename(doc.paths), shareRefusal);
  return { ...doc, paths, components: { ...doc.components, schemas: sorted, responses: { Refusal: REFUSAL } } } as unknown as T;
}

/** How the OpenAPI document is made from the schemas of the routes. */
export const documentOptions: Pick<FastifyDynamicSwaggerOptions, 'transform' | 'transformObject'> = {
  transform: jsonSchemaTransform,
  transformObject: (document) => tidy(jsonSchemaTransformObject(document)),
};
