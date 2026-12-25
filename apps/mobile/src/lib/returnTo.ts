const isScreen = (next: string | string[] | undefined): next is `/${string}` => typeof next === 'string' && /^\/(?![/\\])/.test(next);

/** The screen to open after signing in, or nothing if `next` is not one of this app's: anyone can write a link to the sign-in screen. */
export const screenIn = (next: string | string[] | undefined): `/${string}` | undefined => (isScreen(next) ? next : undefined);
