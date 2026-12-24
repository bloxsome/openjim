import { subscribe } from 'node:diagnostics_channel';
import type { IncomingMessage } from 'node:http';

/**
 * Adds the address each request came from to X-Forwarded-For, as every proxy should.
 * Next passes /v1 on to the API without it, so the API would believe whatever address the
 * caller wrote there, or take everyone for one caller, in its limits on sign-in attempts.
 */
export function noteCallerAddress(): void {
  subscribe('http.server.request.start', (message) => {
    const { request } = message as { request: IncomingMessage };
    const said = request.headers['x-forwarded-for'];
    request.headers['x-forwarded-for'] = [said, request.socket.remoteAddress].flat().filter(Boolean).join(', ');
  });
}
