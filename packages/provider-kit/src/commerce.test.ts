import { FakeCommerceProvider } from './commerce-fake.js';
import { describeCommerceProviderContract } from './testing.js';

describeCommerceProviderContract('fake', async () => {
  const provider = new FakeCommerceProvider();
  const orgId = 'org';
  return {
    provider,
    orgId,
    locationId: 'main',
    currency: 'USD',
    sellThere: async (variantId, quantity) => void provider.sell(orgId, variantId, quantity),
    recountThere: async (variantId, quantity) => provider.recount(orgId, variantId, quantity),
    deleteThere: async (itemId) => provider.deleteItem(orgId, itemId),
    stockWebhook: async () => provider.signWebhook(orgId, [{ type: 'stock.changed' }]),
    catalogueWebhook: async () => provider.signWebhook(orgId, [{ type: 'catalogue.changed' }]),
    tamperedWebhook: async () => ({ ...provider.signWebhook(orgId, []), rawBody: Buffer.from('[{"type":"stock.changed"}]') }),
  };
});
