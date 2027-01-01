'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Counts, filterWords, people, Reasons, usePlans } from '@/components/audience';
import { BroadcastStatus } from '@/components/broadcast-status';
import { channelLabels, LivePreview, MessageLog } from '@/components/messages';
import { api, failure, type Broadcast } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { useLoad, usePoll } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Badge, Card, LoadError, Loading, Notice } from '../../../../ui';

export default function BroadcastPage() {
  const { broadcastId } = useParams<{ broadcastId: string }>();
  const { orgId, can, timezone } = useStaff();
  const path = { orgId, broadcastId };
  const plans = usePlans();
  const broadcast = useLoad<Broadcast>(() => api.GET('/v1/orgs/{orgId}/broadcasts/{broadcastId}', { params: { path } }), [orgId, broadcastId]);
  const b = broadcast.data;
  const live = b?.status === 'preparing' || b?.status === 'sending';
  // Messages being sent when it was canceled still finish.
  usePoll(live || (b?.status === 'canceled' && b.counts.pending > 0), broadcast);

  return (
    <div className="space-y-6">
      <p className="text-sm">
        <Link href="/messages/broadcasts" className="text-brand-ink underline">
          ← Broadcasts
        </Link>
      </p>
      <LoadError error={broadcast.error} onRetry={broadcast.reload} />
      {!b && !broadcast.error && <Loading />}
      {b && (
        <>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold">
                <span className="break-words">{b.name}</span>
                <BroadcastStatus status={b.status} />
                <Badge>{channelLabels[b.channel]}</Badge>
              </h2>
              <p className="mt-1 text-sm text-muted">
                {filterWords(b.filter, plans.data)}. Created {formatDateTime(b.createdAt, timezone)}.
              </p>
            </div>
            {live && can('message.send') && (
              <ActionButton
                variant="danger"
                busy="Canceling…"
                confirm={{
                  title: `Cancel “${b.name}”?`,
                  body:
                    (b.status === 'preparing' ? 'Messages are still being written; no more are added. ' : `${people(b.counts.pending)} will not get it. `) +
                    'What has already gone out cannot be taken back.',
                  action: 'Cancel broadcast',
                }}
                onAction={async () => {
                  const result = await api.POST('/v1/orgs/{orgId}/broadcasts/{broadcastId}/cancel', { params: { path } });
                  const message = failure(result, 'Could not cancel the broadcast');
                  if (message) return message;
                  broadcast.set(result.data!);
                }}
              >
                Cancel broadcast
              </ActionButton>
            )}
          </div>
          {b.status === 'preparing' && <Notice>The messages are being written. The numbers below go up as they are.</Notice>}
          <Counts counts={b.counts} />
          {b.skipReasons.length > 0 && (
            <Card title="Why some were not sent">
              <Reasons reasons={b.skipReasons} />
            </Card>
          )}
          <Card title="Messages">
            <MessageLog broadcastId={b.id} refresh={JSON.stringify(b.counts)} empty="They are listed here as soon as they are written." />
          </Card>
          <Card title="What it says">
            <LivePreview channel={b.channel} category="marketing" subject={b.subject ?? ''} body={b.body} />
          </Card>
        </>
      )}
    </div>
  );
}
