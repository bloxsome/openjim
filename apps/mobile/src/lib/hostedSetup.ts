import type { ApiClient } from '@openjim/api-client';
import { useSyncExternalStore } from 'react';
import { toApiError, unwrap, type PaymentMethod } from './api';
import { storage } from './storage';

/**
 * Saving a payment method on a page the payment provider hosts.
 *
 * The member leaves the app for the provider's page and comes back some time later, by a
 * link into the app, by switching back by hand, or after the app was restarted. What they
 * were doing is remembered here (and in storage, since the app may be restarted meanwhile)
 * so that whichever way they return, the new method is picked up exactly once.
 * Nothing secret is stored: only ids.
 */

/** The screen the member was on when they left for the provider's page. */
export type SetupOrigin = { screen: 'membership' } | { screen: 'plan'; planId: string } | { screen: 'appointment'; typeId: string };

interface Pending {
  userId: string;
  orgId: string;
  origin: SetupOrigin;
  /** Ids of the methods saved before leaving, to tell which one is new afterwards. */
  knownIds: string[];
  startedAt: number;
}

export type SetupOutcome = { id: number; orgId: string; origin: SetupOrigin } & (
  | { kind: 'saved'; method: PaymentMethod }
  /** The provider said the form was completed, yet it holds no new method. */
  | { kind: 'none' }
  | { kind: 'canceled' }
  /** Asked while still waiting: nothing new so far. */
  | { kind: 'not_yet' }
  | { kind: 'error'; message: string }
);

/** How the member came back: the provider's return link, a tap on "refresh", or just reopening the app. */
export type ReturnHint = 'done' | 'canceled' | 'refresh' | 'foreground';

interface State {
  pending: Pending | null;
  outcome: SetupOutcome | null;
  syncing: boolean;
}

const KEY = 'openjim.hostedSetup';
/** A provider's hosted form does not stay open longer than this. */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

let state: State = { pending: null, outcome: null, syncing: false };
const listeners = new Set<() => void>();
let loaded: Promise<void> | null = null;
/** True when the pending setup was found in storage, i.e. the app (or page) was restarted while it was open. */
let restored = false;
let queue: Promise<unknown> = Promise.resolve();
let outcomeSeq = 0;

function set(next: Partial<State>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

function isPending(value: unknown): value is Pending {
  const p = value as Partial<Pending> | null;
  return (
    !!p &&
    typeof p.userId === 'string' &&
    typeof p.orgId === 'string' &&
    typeof p.startedAt === 'number' &&
    Array.isArray(p.knownIds) &&
    p.knownIds.every((id) => typeof id === 'string') &&
    (p.origin?.screen === 'membership' ||
      (p.origin?.screen === 'plan' && typeof p.origin.planId === 'string') ||
      (p.origin?.screen === 'appointment' && typeof p.origin.typeId === 'string'))
  );
}

/** Reads a setup left open before the app was last closed. Safe to call any number of times. */
export function loadHostedSetup(): Promise<void> {
  loaded ??= (async () => {
    try {
      const raw = await storage.get(KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (state.pending) return; // one was started while storage was being read
      if (isPending(parsed) && Date.now() - parsed.startedAt < MAX_AGE_MS) {
        restored = true;
        set({ pending: parsed });
      } else if (raw) {
        await storage.remove(KEY);
      }
    } catch {
      // Unreadable storage only means there is nothing to resume.
    }
  })();
  return loaded;
}

async function forget() {
  set({ pending: null });
  await storage.remove(KEY).catch(() => undefined);
}

/** Remember that the member is leaving for the provider's page. Resolves once it is stored. */
export async function beginHostedSetup(pending: Omit<Pending, 'startedAt'>): Promise<void> {
  await loadHostedSetup();
  restored = false;
  set({ pending: { ...pending, startedAt: Date.now() }, outcome: null });
  await storage.set(KEY, JSON.stringify(state.pending)).catch(() => undefined);
}

/** The member gave up waiting, or the provider's page could not be opened. */
export async function abandonHostedSetup(showCanceled: boolean): Promise<void> {
  const pending = state.pending;
  await forget();
  set({ outcome: pending && showCanceled ? { id: ++outcomeSeq, orgId: pending.orgId, origin: pending.origin, kind: 'canceled' } : null });
}

export function clearSetupOutcome() {
  if (state.outcome) set({ outcome: null });
}

/** True once, if the open setup was carried over from before a restart; the caller then checks on it. */
export function takeRestoredSetup(): boolean {
  const was = restored && state.pending !== null;
  restored = false;
  return was;
}

async function finish(api: ApiClient, who: { userId: string; orgId: string }, hint: ReturnHint): Promise<SetupOutcome | null> {
  await loadHostedSetup();
  const pending = state.pending;
  // Nothing open: this return was already handled (or never started here). Doing nothing keeps repeats harmless.
  if (!pending) return null;
  if (pending.userId !== who.userId || Date.now() - pending.startedAt >= MAX_AGE_MS) {
    await forget();
    return null;
  }
  if (pending.orgId !== who.orgId) return null;

  const base = { id: ++outcomeSeq, orgId: pending.orgId, origin: pending.origin };
  set({ syncing: true });
  let outcome: SetupOutcome | null;
  try {
    const methods = await unwrap(api.POST('/v1/my/orgs/{orgId}/payment-methods/sync', { params: { path: { orgId: pending.orgId } } }));
    const fresh = methods.filter((m) => !pending.knownIds.includes(m.id));
    const added = fresh[fresh.length - 1];
    if (added) outcome = { ...base, kind: 'saved', method: added };
    else if (hint === 'canceled') outcome = { ...base, kind: 'canceled' };
    else if (hint === 'done') outcome = { ...base, kind: 'none' };
    else if (hint === 'refresh') outcome = { ...base, kind: 'not_yet' };
    else outcome = null; // came back without a word from the provider: keep waiting quietly
  } catch (err) {
    outcome = hint === 'canceled' ? { ...base, kind: 'canceled' } : { ...base, kind: 'error', message: toApiError(err).message };
  }
  const settled = outcome !== null && outcome.kind !== 'not_yet' && outcome.kind !== 'error';
  if (settled) await forget();
  set({ syncing: false, ...(outcome ? { outcome } : {}) });
  return outcome;
}

/**
 * Ask the server to pick up what the provider saved, and work out what happened.
 * Calls are handled one after another and only the first one after a setup finds it open,
 * so a return link, the app coming to the foreground and a tap on "refresh" arriving
 * together still produce a single result.
 */
export function finishHostedSetup(api: ApiClient, who: { userId: string; orgId: string }, hint: ReturnHint): Promise<SetupOutcome | null> {
  const next = queue.then(() => finish(api, who, hint));
  queue = next.catch(() => undefined);
  return next;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const snapshot = () => state;

export function useHostedSetupState(): State {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** Only web pages over TLS are opened: never another app's link, a file, or a script. */
export function isSafeHostedUrl(url: unknown): url is string {
  return isWebPage(url) && /^https:/i.test(url);
}

/** For the gym's own web app, which a small gym may run without TLS on its own network. */
export function isWebPage(url: unknown): url is string {
  return typeof url === 'string' && /^https?:\/\/[^\s/?#@\\]+(?:[/?#]\S*)?$/i.test(url);
}
