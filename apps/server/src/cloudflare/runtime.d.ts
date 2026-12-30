/** The little of Cloudflare's runtime that is used here. Its own types replace those of Node.js for the whole program. */
declare module 'cloudflare:workers' {
  export interface DurableObjectState {
    storage: {
      getAlarm(): Promise<number | null>;
      setAlarm(at: number | Date): Promise<void>;
    };
  }
  export class DurableObject<Env> {
    protected ctx: DurableObjectState;
    protected env: Env;
    constructor(ctx: DurableObjectState, env: Env);
  }
}

declare module 'cloudflare:node' {
  export function handleAsNodeRequest(port: number, request: Request): Promise<Response>;
}

/** Filled in by build.ts. */
declare module 'openjim:migrations' {
  const migrations: Record<string, string>;
  export default migrations;
}

/** Comes with pg. */
declare module 'pg-cloudflare' {
  import type { EventEmitter } from 'node:events';
  export class CloudflareSocket extends EventEmitter {
    constructor(ssl: boolean);
    end(data?: Buffer, encoding?: string, callback?: (err?: unknown) => void): this;
    emit(event: string, ...args: unknown[]): boolean;
  }
}
