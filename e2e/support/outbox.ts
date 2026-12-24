import { expect } from '@playwright/test';
import { API, WEB } from './env.ts';

export interface Sent {
  to: string;
  title: string;
  /** The email's HTML or the text's words, with entities decoded. */
  body: string;
}

const entities: Record<string, string> = { '&quot;': '"', '&#39;': "'", '&lt;': '<', '&gt;': '>', '&amp;': '&' };
const decode = (s: string) => s.replace(/&(?:quot|#39|lt|gt|amp);/g, (e) => entities[e]!);

/** What the development providers "sent" to an address, newest first. */
export async function outbox(to: string): Promise<Sent[]> {
  const page = await (await fetch(`${API}/v1/dev/outbox`)).text();
  return [...page.matchAll(/<summary>\S+ <b>(.*?)<\/b> (.*?)<\/summary>(.*?)<\/details>/gs)]
    .map(([, address, title, body]) => ({ to: decode(address!), title: decode(title!), body: decode(decode(body!)) }))
    .filter((m) => m.to === to);
}

/** Wait until exactly `count` messages with `words` in them have gone to an address, and return them. */
export async function expectSent(to: string, words: string, count = 1): Promise<Sent[]> {
  const matching = async () => (await outbox(to)).filter((m) => m.title.includes(words) || m.body.includes(words));
  await expect.poll(async () => (await matching()).length, { message: `messages to ${to} with “${words}”`, timeout: 15_000 }).toBe(count);
  return matching();
}

type LinkKind = 'verify-email' | 'reset-password' | 'invite' | 'join' | 'unsubscribe' | 'trial';

/** Wait for a link of the web app sent to an address; the newest one, and not `after` when given. */
export async function linkSentTo(to: string, kind: LinkKind, after?: string): Promise<string> {
  let link: string | undefined;
  await expect
    .poll(
      async () => {
        const links = (await outbox(to)).flatMap((m) => m.body.match(new RegExp(`${WEB}/${kind}[^"\\s<]*`)) ?? []);
        link = links[0];
        return link !== undefined && link !== after;
      },
      { message: `a ${kind} link sent to ${to}`, timeout: 15_000 },
    )
    .toBe(true);
  return link!;
}
