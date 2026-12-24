'use client';

import { BroadcastComposer } from '@/components/broadcasts';
import { useStaff } from '@/lib/session';
import { ErrorNote } from '../../../../ui';

export default function NewBroadcastPage() {
  const { can } = useStaff();
  if (!can('message.send')) return <ErrorNote>Your role does not let you send messages.</ErrorNote>;
  return <BroadcastComposer />;
}
