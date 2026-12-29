import { headers } from 'next/headers';
import { GymTheme } from './gym-theme';

/**
 * The gym's color for a public page, which is part of the first answer so that no other color shows before it. `path` is a
 * public address of the API whose answer has the `brandColor`. When the API cannot be asked, the page has the default.
 */
export async function PublicGymTheme({ path }: { path: string }) {
  const forwarded = (await headers()).get('x-forwarded-for') ?? '';
  let color: unknown;
  try {
    const answer = await fetch(`${process.env.API_URL}/v1/public/${path}`, {
      // The limit on requests is per visitor, not for all of them together.
      headers: { 'x-forwarded-for': forwarded },
      signal: AbortSignal.timeout(3000),
      cache: 'no-store',
    });
    if (answer.ok) color = ((await answer.json()) as { brandColor?: unknown }).brandColor;
  } catch {
    return null;
  }
  return <GymTheme color={typeof color === 'string' ? color : null} />;
}
