import { randomBytes } from 'node:crypto';

/** A URL-safe, unique-enough handle for public links: "iron-works-3f9a1c". */
export function newSlug(name: string): string {
  const base = name
    .toLowerCase()
    .normalize('NFKD')
    // The accents that normalizing split off their letters.
    .replace(/\p{M}+/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${base || 'gym'}-${randomBytes(3).toString('hex')}`;
}
