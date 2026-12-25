'use client';

import { Failure } from '@/components/failure';

/** Inside the staff layout, so the navigation stays. */
export default function StaffErrorPage({ retry }: { retry: () => void }) {
  return <Failure retry={retry} />;
}
