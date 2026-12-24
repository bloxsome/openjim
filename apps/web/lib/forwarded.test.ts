import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { noteCallerAddress } from './forwarded';

it('adds the address a request came from behind whatever the caller claims', async () => {
  noteCallerAddress();
  const server = createServer((req, res) => res.end(req.headers['x-forwarded-for']));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const seen = async (headers: Record<string, string>) => (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, { headers })).text();
  try {
    expect(await seen({})).toBe('127.0.0.1');
    expect(await seen({ 'x-forwarded-for': '6.6.6.6' })).toBe('6.6.6.6, 127.0.0.1');
  } finally {
    server.close();
  }
});
