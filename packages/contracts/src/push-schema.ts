import { z } from 'zod';
import { readPushLink, type PushLink as Link } from './push.js';

/** `readPushLink` as a schema. Apart from it, so that the apps can load the rule without Zod. */
export const PushLink = z.unknown().transform((data, ctx) => {
  const link = readPushLink(data);
  if (link) return link;
  ctx.addIssue({ code: 'custom', message: 'Not a link to a screen of the app' });
  return z.NEVER;
});
export type PushLink = Link;
