import { createHmac, timingSafeEqual } from 'node:crypto';
import { parse, stringify } from 'node:querystring';

/** Splits an address without normalizing it: `new URL()` would re-encode characters Twilio signed as they were. */
const URL_PARTS = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*@)?(\[[^\]]*\]|[^:/?#]*)(:\d*)?(.*)$/is;

/** The address without a port and with one. Twilio may sign either, whichever was registered. */
function portVariants(url: string): string[] {
  const match = URL_PARTS.exec(url);
  if (!match) return [url];
  const [, scheme = '', user = '', host = '', port, rest = ''] = match;
  const standard = scheme.toLowerCase() === 'https://' ? ':443' : ':80';
  return [`${scheme}${user}${host}${rest}`, `${scheme}${user}${host}${port ?? standard}${rest}`];
}

function legacyQuery(url: string): string {
  const start = url.indexOf('?');
  return start === -1 || start === url.length - 1 ? url : `${url.slice(0, start)}?${stringify(parse(url.slice(start + 1)))}`;
}

/** The addresses Twilio's own SDK tries, in the same order: as received, then the escaped forms some of its back ends sign. */
function candidateUrls(url: string): string[] {
  const candidates = portVariants(url);
  if (URL.canParse(url)) {
    const normalized = portVariants(new URL(url).toString());
    candidates.push(...normalized, ...normalized.map(legacyQuery));
  }
  return [...new Set(candidates)];
}

/** Twilio's signature: base64 HMAC-SHA1 over the address followed by every parameter, sorted, as name then value. */
export function twilioSignature(authToken: string, url: string, params: URLSearchParams): string {
  let data = url;
  for (const name of [...new Set(params.keys())].sort()) {
    for (const value of [...new Set(params.getAll(name))].sort()) data += name + value;
  }
  return createHmac('sha1', authToken).update(data, 'utf8').digest('base64');
}

export function isValidSignature(authToken: string, signature: string, url: string, params: URLSearchParams): boolean {
  const given = Buffer.from(signature);
  return candidateUrls(url).some((candidate) => {
    const expected = Buffer.from(twilioSignature(authToken, candidate, params));
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}
