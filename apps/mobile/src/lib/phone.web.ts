import type { PhoneNotifications } from './phone.types';

/** A browser gets no notifications. The end-to-end tests put a stand-in here before the app starts. */
export const phone: PhoneNotifications | null = (globalThis as { openjimPhone?: PhoneNotifications }).openjimPhone ?? null;
