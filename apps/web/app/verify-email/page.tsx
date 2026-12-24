import type { Metadata } from 'next';
import { VerifyEmail } from './verify-email';

/** The address of this page holds a secret, so it is never passed on as a referrer. */
export const metadata: Metadata = { title: 'Confirm your email · OpenJim', referrer: 'no-referrer' };

export default function Page() {
  return <VerifyEmail />;
}
