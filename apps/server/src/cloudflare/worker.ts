import { handleAsNodeRequest } from 'cloudflare:node';
import { DurableObject } from 'cloudflare:workers';
import migrations from 'openjim:migrations';
import { loadConfig } from '../config.js';
import { migrate } from '../db/migrate.js';
import { createServer } from '../setup.js';
import { createShift, type Shift } from '../shift.js';

interface Env {
  SERVER: { getByName(name: string): { fetch(request: Request): Promise<Response> } };
  [setting: string]: unknown;
}

const PORT = 4000;

// The job queue notes how busy each server is. Here that is not known, and asking fails.
process.cpuUsage = () => ({ user: 0, system: 0 });

/**
 * The whole server on Cloudflare: one object that answers the API and, while
 * there is something to do, runs the worker. The worker runs inside an alarm,
 * which keeps the object alive meanwhile and is repeated if it fails.
 */
export class Server extends DurableObject<Env> {
  private starting: Promise<Shift> | undefined;
  private working = false;

  /** One start for everybody who waits for it. After a failure the next one tries again. */
  private ready(): Promise<Shift> {
    return (this.starting ??= this.start().catch((err: unknown) => {
      this.starting = undefined;
      throw err;
    }));
  }

  private async start(): Promise<Shift> {
    const settings = Object.fromEntries(Object.entries(this.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    // The address in the header is the one Cloudflare saw: see below.
    const config = loadConfig({ NODE_ENV: 'production', TRUST_PROXY: '1', ...settings });
    await migrate(config.databaseUrl, (msg) => console.log(`[migrate] ${msg}`), migrations);
    const { app, startWorker } = await createServer(config, { write: (line) => console.log(line.trimEnd()) });
    await app.listen({ port: PORT });
    return createShift({ start: startWorker, log: app.log });
  }

  async fetch(request: Request): Promise<Response> {
    const shift = await this.ready();
    // Only what may reach the database, which is awake then anyway. Anybody can ask for other addresses.
    if (new URL(request.url).pathname.startsWith('/v1/')) {
      shift.touch();
      if (!this.working) await this.ctx.storage.setAlarm(Date.now());
    }
    return handleAsNodeRequest(PORT, request);
  }

  async alarm(): Promise<void> {
    this.working = true;
    let next = new Date(Date.now() + 60_000);
    try {
      next = await (await this.ready()).run();
    } catch (err) {
      // The database may be away. Cloudflare gives up on an alarm that fails several times.
      console.error('worker failed, will try again', err);
    } finally {
      this.working = false;
      await this.ctx.storage.setAlarm(next);
    }
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    const headers = new Headers(request.headers);
    // Callers can send this header too, so whatever it says is replaced.
    headers.set('x-forwarded-for', request.headers.get('cf-connecting-ip') ?? '127.0.0.1');
    return env.SERVER.getByName('server').fetch(new Request(request, { headers }));
  },
};
