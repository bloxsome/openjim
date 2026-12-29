import type { Metadata } from 'next';
import { DeleteAccount } from './delete-account';

export const metadata: Metadata = { title: 'Delete my account · OpenJim' };

export default function Page() {
  return <DeleteAccount />;
}
