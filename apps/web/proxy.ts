import { NextResponse, type NextRequest } from 'next/server';
import type { EnquiryForm } from './lib/api';

/** Which websites may show a gym's enquiry form in a frame. next.config.ts refuses framing for everything else. */
export const config = { matcher: '/join/:slug/enquire' };

export async function proxy(req: NextRequest): Promise<NextResponse> {
  const response = NextResponse.next();
  const origins = await embedOrigins(req);
  response.headers.set('Content-Security-Policy', `frame-ancestors ${origins.join(' ') || "'none'"}`);
  return response;
}

/** None when the form is closed or the API cannot be asked. The API has checked that each is a plain origin. */
async function embedOrigins(req: NextRequest): Promise<string[]> {
  const slug = req.nextUrl.pathname.split('/')[2]!;
  try {
    const answer = await fetch(`${process.env.API_URL}/v1/public/orgs/${slug}/enquiry-form`, {
      // The limit on requests is per visitor, not for all of them together.
      headers: { 'x-forwarded-for': req.headers.get('x-forwarded-for') ?? '' },
      signal: AbortSignal.timeout(3000),
      cache: 'no-store',
    });
    return answer.ok ? ((await answer.json()) as EnquiryForm).embedOrigins : [];
  } catch {
    return [];
  }
}
