import type { Metadata } from 'next';
import { AcceptInvite } from './accept-invite';

/** The address of this page holds a secret, so it is never passed on as a referrer. */
export const metadata: Metadata = { title: 'Staff invite · OpenJim', referrer: 'no-referrer' };

export default function Page() {
  return <AcceptInvite />;
}
