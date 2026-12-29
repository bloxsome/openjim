import { storage } from './storage';

/**
 * Whether someone wants notifications on this phone. It stays after they sign out, so that signing in again brings their
 * notifications back; others who sign in here are asked for themselves. Deleting the account takes it away.
 */
export type Answer = 'on' | 'off' | 'later';

const keyFor = (userId: string) => `openjim.notifications.${userId}`;

export const answerOf = async (userId: string) => (await storage.get(keyFor(userId))) as Answer | null;
export const keepAnswer = (userId: string, answer: Answer) => storage.set(keyFor(userId), answer);
export const forgetAnswer = (userId: string) => storage.remove(keyFor(userId)).catch(() => {});
