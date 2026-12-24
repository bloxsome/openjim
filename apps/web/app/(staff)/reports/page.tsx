'use client';

import { REPORT_KEYS, REPORTS } from '@openjim/contracts/reports';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';
import { EmptyState, Loading } from '@/app/ui';
import { useStaff } from '@/lib/session';

/** Opens the first report this person may see, for the period in the address. */
export default function ReportsPage() {
  const { can } = useStaff();
  const router = useRouter();
  const search = useSearchParams().toString();
  const first = REPORT_KEYS.find((key) => can(REPORTS[key].permission));
  useEffect(() => {
    if (first) router.replace(`/reports/${first}${search && `?${search}`}`);
  }, [first, router, search]);
  return first ? <Loading /> : <EmptyState title="Your role does not let you see reports">Someone who manages roles can change that in Settings.</EmptyState>;
}
