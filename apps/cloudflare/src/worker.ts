import { DurableObject, env, type DurableObjectState } from 'cloudflare:workers';
import { api } from './api.ts'; // Before the web app: see there.
import web from '../../web/.open-next/worker.js';
import { fromCaller } from '../../server/src/cloudflare/caller.ts';

/** The API and the background worker. Their code is only loaded where they run, not wherever a page is served. */
export class Server extends DurableObject<typeof env> {
  private readonly server;

  constructor(ctx: DurableObjectState, settings: typeof env) {
    super(ctx, settings);
    this.server = import('../../server/dist-cloudflare/worker.mjs').then((module) => new module.Server(ctx, settings));
  }

  async fetch(request: Request): Promise<Response> {
    return (await this.server).fetch(request);
  }

  async alarm(): Promise<void> {
    await (await this.server).alarm();
  }
}

/** Everything a gym needs, at one address: the API under /v1, and the web app. */
export default {
  fetch(request: Request, settings: unknown, ctx: unknown): Promise<Response> {
    const from = fromCaller(request);
    return new URL(request.url).pathname.startsWith('/v1/') ? api(from) : web.fetch(from, settings, ctx);
  },
};
