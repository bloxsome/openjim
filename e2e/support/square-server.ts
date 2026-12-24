import { createServer } from 'node:http';
import { FakeSquare } from '@openjim/payments-square/testing';
import { SQUARE_PORT } from './env.ts';
import { SQUARE } from './square.ts';

/**
 * Loaded into the server under test before it starts: calls to Square's sandbox
 * are answered by the adapter's in-memory Square, everything else goes out as usual.
 */
const square = new FakeSquare();
square.addAccount(SQUARE.accessToken);
const network = globalThis.fetch;
globalThis.fetch = (input, init) => (new URL(input instanceof Request ? input.url : input).host === 'connect.squareupsandbox.com' ? square.fetch(input, init) : network(input, init));

/** What people do in Square itself, by POST from the tests: the name of the action in the path, its arguments in the body. */
const ACTIONS: Record<string, (...args: any[]) => unknown> = {
  addAccount: (token) => square.addAccount(token),
  addItem: (token, item, variations) => square.addItem(token, item, variations),
  renameItem: (token, itemId, name) => square.editItem(token, itemId, (item) => void (item.item_data.name = name)),
  deleteItem: (token, itemId) => square.deleteItem(token, itemId),
  itemsOf: (token) => square.itemsOf(token),
  sell: (token, variationId, quantity) => square.sell(token, variationId, quantity),
  recount: (token, variationId, quantity) => square.recount(token, variationId, quantity),
  onHand: (token, variationId) => square.onHand(token, variationId),
};

createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  try {
    const answer = ACTIONS[req.url!.slice(1)]!(...JSON.parse(Buffer.concat(chunks).toString('utf8')));
    res.end(JSON.stringify(answer ?? null));
  } catch (err) {
    res.writeHead(500).end(String(err));
  }
})
  .listen(SQUARE_PORT, '127.0.0.1')
  .unref();
