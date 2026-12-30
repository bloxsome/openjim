import { DurableObject } from 'cloudflare:workers';
import { setStorage } from './databases.js';
import { runTests } from './vitest.js';
// The bundler puts the test file here.
import 'the-test-file';

export class Gym extends DurableObject {
  async fetch(): Promise<Response> {
    setStorage(this.ctx.storage);
    const results = await runTests();
    return Response.json({ results });
  }
}
export default {
  fetch: (req: Request, env: { GYM: DurableObjectNamespace }) => env.GYM.get(env.GYM.idFromName('gym')).fetch(req),
};
