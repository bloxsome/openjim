/** Stands in for app.ts: "inject" of Fastify does not work here, so requests of tests take the way of real ones. */
import { handleAsNodeRequest } from 'cloudflare:node';
import type { FastifyInstance, InjectOptions } from 'fastify';
import * as real from '../../app.js';

export * from '../../app.js';
let port = 4000;

export async function buildApp(options: Parameters<typeof real.buildApp>[0]): Promise<FastifyInstance> {
  const app = await real.buildApp(options);
  const own = ++port;
  const ready = app.listen({ port: own, host: '0.0.0.0' });
  const inject = async (given: InjectOptions | string) => {
    await ready;
    const { method = 'GET', url: path, query, headers = {}, payload, body = payload, cookies } = typeof given === 'string' ? ({ url: given } as InjectOptions) : given;
    const url = new URL(String(path), 'http://localhost');
    for (const [k, v] of Object.entries((query ?? {}) as Record<string, unknown>)) for (const one of [v].flat()) url.searchParams.append(k, String(one));
    const sent = new Headers();
    for (const [k, v] of Object.entries(headers)) if (v !== undefined) sent.set(k, String(v));
    if (cookies) sent.set('cookie', Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '));
    const raw = body === undefined || typeof body === 'string' || body instanceof Uint8Array;
    if (!raw && !sent.has('content-type')) sent.set('content-type', 'application/json');
    const res = await handleAsNodeRequest(own, new Request(url, { method, headers: sent, body: (raw ? body : JSON.stringify(body)) as string, redirect: 'manual' }));
    const bytes = Buffer.from(await res.arrayBuffer());
    const text = bytes.toString();
    const got: Record<string, unknown> = Object.fromEntries(res.headers);
    const set = res.headers.getSetCookie();
    if (set.length) got['set-cookie'] = set.length > 1 ? set : set[0];
    return {
      statusCode: res.status,
      headers: got,
      body: text,
      payload: text,
      rawPayload: bytes,
      json: () => JSON.parse(text),
      cookies: set.map((c: string) => {
        const [pair = '', ...attributes] = c.split('; ');
        const [name, value = ''] = pair.split(/=(.*)/s);
        return { name, value: decodeURIComponent(value), ...Object.fromEntries(attributes.map((a: string) => { const [k = '', v] = a.split('='); return [k === 'Max-Age' ? 'maxAge' : k[0]!.toLowerCase() + k.slice(1), k === 'Max-Age' ? Number(v) : (v ?? true)]; })) };
      }),
    };
  };
  return Object.assign(app, { inject }) as unknown as FastifyInstance;
}
