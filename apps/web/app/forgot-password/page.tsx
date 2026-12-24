import type { Metadata } from 'next';
import { ForgotPassword } from './forgot-password';

export const metadata: Metadata = { title: 'Forgot password · OpenJim', referrer: 'no-referrer' };

export default function Page() {
  return <ForgotPassword />;
}
