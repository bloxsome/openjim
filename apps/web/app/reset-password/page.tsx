import type { Metadata } from 'next';
import { ResetPassword } from './reset-password';

/** The address of this page holds a secret, so it is never passed on as a referrer. */
export const metadata: Metadata = { title: 'Choose a new password · OpenJim', referrer: 'no-referrer' };

export default function Page() {
  return <ResetPassword />;
}
