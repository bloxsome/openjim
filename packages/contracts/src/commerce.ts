import { z } from 'zod';

const id = z.uuid();
const NamedRef = z.object({ id, name: z.string() });

/** Whose names, prices and counts win: OpenJim's, or those of the outside till. */
export const CommerceOwner = z.enum(['openjim', 'outside']);

export const CommerceConnection = z.object({
  provider: z.string(),
  displayName: z.string(),
  owner: CommerceOwner,
  locations: z.array(z.object({ locationId: id, externalId: z.string(), externalName: z.string() })),
  /** True while a comparison is running or about to. */
  busy: z.boolean(),
  lastSyncedAt: z.iso.datetime().nullable(),
  /** When it is tried again after a failure; null when the last attempt went well. */
  nextAttemptAt: z.iso.datetime().nullable(),
  /** How many things need a person. */
  problems: z.number().int(),
  /** How many products are kept alike. */
  linked: z.number().int(),
});

export const CommerceStatus = z.object({
  /** Outside tills this server can connect. */
  available: z.array(
    z.object({
      provider: z.string(),
      displayName: z.string(),
      /** This organization has entered its keys, here or as its payment provider. */
      keysStored: z.boolean(),
      /** The address to register there. The same one as for payments. */
      webhookUrl: z.string(),
      /** What to subscribe it to there, for changes to show up at once. */
      webhookEvents: z.array(z.string()),
      credentialFields: z.array(z.object({ key: z.string(), label: z.string(), help: z.string().nullable(), secret: z.boolean() })),
    }),
  ),
  connection: CommerceConnection.nullable(),
});

export const CommerceKeysBody = z.object({ credentials: z.record(z.string().max(60), z.string().min(1).max(500)) });

export const OutsideLocation = z.object({ id: z.string(), name: z.string(), currency: z.string(), active: z.boolean() });

export const CommerceSettingsBody = z.object({
  provider: z.string().min(1).max(40),
  owner: CommerceOwner,
  /** Which of its locations is which of OpenJim's. The others are left alone. */
  locations: z.array(z.object({ locationId: id, externalId: z.string().min(1).max(200) })).min(1).max(200),
});

/** What a first comparison with these settings would do. Nothing has been changed yet. */
export const CommercePreview = z.object({
  /** On both sides. */
  linked: z.number().int(),
  /** By name: what would be added on the side that follows. */
  created: z.array(z.string()),
  /** In words: what would change on the side that follows. */
  changes: z.array(z.string()),
  /** What would be left for a person to decide. */
  questions: z.array(z.string()),
});

export const CommerceAction = z.enum(['link', 'create', 'exclude']);

export const CommerceLogEntry = z.object({
  id,
  scope: z.enum(['connection', 'catalogue', 'stock']),
  message: z.string(),
  product: NamedRef.nullable(),
  createdAt: z.iso.datetime(),
  /** Null for something that was simply done. */
  problem: z
    .object({
      /** Null while it lasts. */
      resolvedAt: z.iso.datetime().nullable(),
      /** Null when it went away by itself. */
      resolvedBy: z.string().nullable(),
      /** What can be done about it here. Empty when it has to be put right elsewhere. */
      actions: z.array(CommerceAction),
      /** What it can be linked with. */
      candidates: z.array(z.object({ id: z.string(), name: z.string() })),
    })
    .nullable(),
});

export const ResolveCommerceProblemBody = z.discriminatedUnion('action', [
  /** They are the same. */
  z.object({ action: z.literal('link'), candidateId: z.string().min(1).max(200) }),
  /** They are not: add it on the other side as something new. */
  z.object({ action: z.literal('create') }),
  /** Leave it alone on both sides. */
  z.object({ action: z.literal('exclude') }),
]);

export const CommerceLink = z.object({
  id,
  state: z.enum(['linked', 'create', 'excluded']),
  /** What it is called at the outside till, or here when it is not there. */
  name: z.string(),
  product: NamedRef.nullable(),
});
