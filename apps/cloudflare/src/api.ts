import { env } from 'cloudflare:workers';

/** What the web app is built to call the API (build.sh). It leads nowhere outside this Worker. */
const ORIGIN = 'http://openjim.internal';

export const api = (request: Request): Promise<Response> => env.SERVER.getByName('server').fetch(request);

// The web app's own reads, for a gym's color and for the websites that may show its form, stay inside.
// First of all modules, so that whatever keeps a `fetch` when it is loaded has this one.
const outside = globalThis.fetch;
globalThis.fetch = (input, init) => (new URL(input instanceof Request ? input.url : input).origin === ORIGIN ? api(new Request(input, init)) : outside(input, init));
