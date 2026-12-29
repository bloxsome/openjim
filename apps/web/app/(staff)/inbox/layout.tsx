'use client';

import { useParams } from 'next/navigation';
import type { ReactNode } from 'react';
import { ConversationList } from '@/components/inbox';
import { useStaff } from '@/lib/session';
import { EmptyState, PageHeader } from '../../ui';

/** The list beside the open conversation; on a phone, one or the other. */
export default function InboxLayout({ children }: { children: ReactNode }) {
  const { can } = useStaff();
  const { conversationId } = useParams<{ conversationId?: string }>();
  if (!can('inbox.read')) return <EmptyState title="Not available">Your role does not let you read messages to the gym.</EmptyState>;
  return (
    <>
      <div className={conversationId ? 'sr-only lg:not-sr-only' : ''}>
        <PageHeader title="Inbox" subtitle="What members, leads and others write to the gym." />
      </div>
      <div className="gap-6 lg:grid lg:grid-cols-[20rem_minmax(0,1fr)]">
        <div className={conversationId ? 'hidden lg:block' : ''}>
          <ConversationList />
        </div>
        <div className={conversationId ? '' : 'hidden lg:block'}>{children}</div>
      </div>
    </>
  );
}
