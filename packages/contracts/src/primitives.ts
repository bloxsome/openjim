import { z } from 'zod';
import { CURRENCIES } from './money.js';

export const id = z.uuid();
export const isoDateTime = z.iso.datetime({ offset: true });
export const isoDate = z.iso.date();
export const currency = z
  .string()
  .length(3)
  .toUpperCase()
  .refine((code) => CURRENCIES.includes(code), 'Unknown currency. Use an ISO 4217 code such as USD or EUR');
/** Integer amount in the currency's minor unit (cents for USD), as `currencyDigits` has it. */
export const minorUnits = z.number().int().min(0).max(100_000_000);
export const NamedRef = z.object({ id, name: z.string() });
export const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour HH:MM');

/** `#rgb` or `#rrggbb`. It ends up in stylesheets, so nothing else is let through. */
export const hexColor = z.string().trim().toLowerCase().regex(/^#([0-9a-f]{3}|[0-9a-f]{6})$/, 'Use # and three or six digits, such as #2563eb');
/** The gym's own color, as `#rgb` or `#rrggbb`; null for the default of the apps. */
export const brandColor = z.string().nullable();

/** One page of a list, as every list that is paged takes it. */
export const page = {
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
};

/** What a provider asks an organization to enter to connect its own account. */
export const credentialFields = z.array(z.object({ key: z.string(), label: z.string(), help: z.string().optional(), secret: z.boolean() }));
/** An organization's own keys at a provider, by the key of the field. */
export const providerCredentials = z.record(z.string().max(60), z.string().min(1).max(500));
