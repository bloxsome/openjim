'use client';

import { useEffect } from 'react';
import { api, type Inbox } from '@/lib/api';
import { useLoad, usePoll } from '@/lib/hooks';
import { useStaff } from '@/lib/session';

// Apart from the inbox itself, so that the menu on every page does not load that too.

/** Tells the count in the menu and the list that something was read, answered or closed here, so that they need not wait. */
const CHANGED = 'openjim:inbox';
export const announce = () => window.dispatchEvent(new Event(CHANGED));
export function useAnnounced(reload: () => void) {
  useEffect(() => {
    window.addEventListener(CHANGED, reload);
    return () => window.removeEventListener(CHANGED, reload);
  }, [reload]);
}

export const useInbox = () => {
  const { orgId, can } = useStaff();
  const allowed = can('inbox.read');
  const inbox = useLoad<Inbox>(allowed ? () => api.GET('/v1/orgs/{orgId}/inbox', { params: { path: { orgId } } }) : null, [orgId, allowed]);
  useAnnounced(inbox.reload);
  return inbox;
};

/** How many conversations are unread, for the menu. Nothing to those who may not read them. */
export function useUnreadConversations(): number | undefined {
  const { can } = useStaff();
  const inbox = useInbox();
  usePoll(can('inbox.read'), inbox, 30_000);
  return can('inbox.read') ? inbox.data?.unread : undefined;
}
