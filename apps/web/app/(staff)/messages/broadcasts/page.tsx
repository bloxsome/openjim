'use client';

import Link from 'next/link';
import { countWords, filterWords, usePlans } from '@/components/audience';
import { BroadcastStatus } from '@/components/broadcast-status';
import { channelLabels } from '@/components/messages';
import { api, type Broadcast } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { useNewest, usePoll } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Button, Card, EmptyState, LinkButton, LoadError, Loading, Table, Td, Th } from '../../../ui';

export default function BroadcastsPage() {
  const { orgId, can, timezone } = useStaff();
  const plans = usePlans();
  const list = useNewest<Broadcast>((limit, offset) => api.GET('/v1/orgs/{orgId}/broadcasts', { params: { path: { orgId }, query: { limit, offset } } }), [orgId]);
  usePoll(
    list.rows.some((b) => b.status === 'preparing' || b.status === 'sending'),
    list,
  );
  const create = can('message.send') && (
    <LinkButton small variant="primary" href="/messages/broadcasts/new">
      New broadcast
    </LinkButton>
  );

  return (
    <Card title="Broadcasts" actions={list.rows.length > 0 && create}>
      <LoadError error={list.error} onRetry={list.reload} />
      {!list.data && !list.error && <Loading />}
      {list.data?.length === 0 && (
        <EmptyState title="No broadcasts yet" action={create}>
          A broadcast is one email or text to many people at once. It goes only to people who agreed to get news and offers.
        </EmptyState>
      )}
      {list.rows.length > 0 && (
        <Table
          caption="Broadcasts"
          head={
            <>
              <Th>Name</Th>
              <Th>To</Th>
              <Th>Status</Th>
              <Th>Messages</Th>
              <Th>Created</Th>
            </>
          }
        >
          {list.rows.map((b) => (
            <tr key={b.id}>
              <Td className="max-w-xs">
                <Link href={`/messages/broadcasts/${b.id}`} className="font-medium break-words text-brand-ink underline">
                  {b.name}
                </Link>
                <span className="block text-xs text-muted">{channelLabels[b.channel]}</span>
              </Td>
              <Td className="max-w-xs">{filterWords(b.filter, plans.data)}</Td>
              <Td>
                <BroadcastStatus status={b.status} />
              </Td>
              <Td>{countWords(b.counts)}</Td>
              <Td className="whitespace-nowrap">{formatDateTime(b.createdAt, timezone)}</Td>
            </tr>
          ))}
        </Table>
      )}
      {list.more && (
        <div className="mt-4">
          <Button variant="secondary" disabled={list.loading} onClick={list.loadMore}>
            {list.loading ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}
    </Card>
  );
}
