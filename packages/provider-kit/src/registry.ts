import type { PaymentProvider } from './payments.js';

/** Holds the payment providers enabled for an installation. */
export class PaymentProviderRegistry {
  private readonly providers = new Map<string, PaymentProvider>();

  register(provider: PaymentProvider): this {
    if (this.providers.has(provider.id)) {
      throw new Error(`Payment provider "${provider.id}" is already registered`);
    }
    this.providers.set(provider.id, provider);
    return this;
  }

  get(id: string): PaymentProvider {
    const provider = this.providers.get(id);
    if (!provider) throw new Error(`Unknown payment provider "${id}"`);
    return provider;
  }

  list(): PaymentProvider[] {
    return [...this.providers.values()];
  }
}
