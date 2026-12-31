'use client';

import { useRouter } from 'next/navigation';
import { api, failure } from '@/lib/api';
import { useStaff } from '@/lib/session';
import { ActionButton } from '@/app/ui';

/** From a profile to the conversation with that person. */
export function ConversationButton({ personId }: { personId: string }) {
  const { orgId } = useStaff();
  const router = useRouter();
  return (
    <ActionButton
      small={false}
      onAction={async () => {
        const result = await api.PUT('/v1/orgs/{orgId}/people/{personId}/conversation', { params: { path: { orgId, personId } } });
        const problem = failure(result, 'Could not open the conversation');
        if (problem) return problem;
        router.push(`/inbox/${result.data!.id}`);
      }}
    >
      Conversation
    </ActionButton>
  );
}
