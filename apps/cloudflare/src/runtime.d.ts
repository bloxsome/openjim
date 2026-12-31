/** The little of Cloudflare's runtime that is used here, and what the builds leave behind. */
declare module 'cloudflare:workers' {
  export interface DurableObjectState {
    readonly id: unknown;
  }
  export const env: { SERVER: { getByName(name: string): { fetch(request: Request): Promise<Response> } } };
  export class DurableObject<Env> {
    protected ctx: DurableObjectState;
    protected env: Env;
    constructor(ctx: DurableObjectState, env: Env);
  }
}

declare module '*/.open-next/worker.js' {
  const web: { fetch(request: Request, env: unknown, ctx: unknown): Promise<Response> };
  export default web;
}

declare module '*/dist-cloudflare/worker.mjs' {
  export class Server {
    constructor(ctx: unknown, env: unknown);
    fetch(request: Request): Promise<Response>;
    alarm(): Promise<void>;
  }
}
