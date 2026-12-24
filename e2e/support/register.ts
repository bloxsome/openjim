import { signedWebhook, squareEvent } from '@openjim/payments-square/testing';
import { API, SQUARE_PORT } from './env.ts';
import { unique, type Gym } from './gym.ts';
import { SQUARE } from './square.ts';

/** A Square account of the test's own, with what people do at its register. Everything done there is reported to the gym the way Square does. */
export class Register {
  readonly keys = { ...SQUARE, accessToken: unique('EAAA-register') };

  private constructor(private readonly gym: Gym) {}

  static async open(gym: Gym): Promise<Register> {
    const register = new Register(gym);
    await register.act('addAccount');
    return register;
  }

  /** An item that comes in one kind, with this many on the shelf. */
  async addItem(name: string, amount: number, stock: number): Promise<{ id: string; variationId: string }> {
    const item = await this.act('addItem', { name }, [{ price_money: { amount, currency: 'USD' } }]);
    const variationId = item.item_data.variations[0].id as string;
    await this.act('recount', variationId, stock);
    return { id: item.id, variationId };
  }

  async sell(variationId: string, quantity: number): Promise<void> {
    await this.act('sell', variationId, quantity);
    await this.report('inventory.count.updated');
  }

  async rename(itemId: string, name: string): Promise<void> {
    await this.act('renameItem', itemId, name);
    await this.report('catalog.version.updated');
  }

  async deleteItem(itemId: string): Promise<void> {
    await this.act('deleteItem', itemId);
    await this.report('catalog.version.updated');
  }

  /** What is on sale there and how much of it is left. */
  async shelf(): Promise<Record<string, number>> {
    const items: any[] = await this.act('itemsOf');
    return Object.fromEntries(await Promise.all(items.map(async (i) => [i.item_data.name, await this.act('onHand', i.item_data.variations[0].id)])));
  }

  private async act(action: string, ...args: unknown[]): Promise<any> {
    const res = await fetch(`http://127.0.0.1:${SQUARE_PORT}/${action}`, { method: 'POST', body: JSON.stringify([this.keys.accessToken, ...args]) });
    if (!res.ok) throw new Error(`Square, ${action}: ${await res.text()}`);
    return res.json();
  }

  private async report(type: string): Promise<void> {
    const url = `${API}/v1/webhooks/payments/square/${this.gym.id}`;
    const { headers, rawBody } = signedWebhook(squareEvent(type, { id: 'reported' }), { key: this.keys.webhookSignatureKey, url });
    const res = await fetch(url, { method: 'POST', headers: { ...(headers as Record<string, string>), 'content-type': 'application/json' }, body: new Uint8Array(rawBody) });
    if (!res.ok) throw new Error(`Webhook: ${res.status} ${await res.text()}`);
  }
}
