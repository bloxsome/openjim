'use client';

import Link from 'next/link';
import { api, type Lead, type TimelineEntry } from '@/lib/api';
import { formatCalendarDate, formatDateTime, formatDayTime } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Badge, Card, Details, EmptyState, LoadError, Loading } from '@/app/ui';
import { inboxChannels } from './conversation';
import { LeadActions, StageBadge, stageName } from './leads';

const channels = { ...inboxChannels, push: 'Notification in the app' };

export function ActivityTab({ personId, onChanged }: { personId: string; onChanged: () => void }) {
  const { orgId, timezone } = useStaff();
  const path = { orgId, personId };
  const lead = useLoad<Lead>(() => api.GET('/v1/orgs/{orgId}/people/{personId}/lead', { params: { path } }), [orgId, personId]);
  const timeline = useLoad<TimelineEntry[]>(() => api.GET('/v1/orgs/{orgId}/people/{personId}/timeline', { params: { path } }), [orgId, personId]);
  const { data } = lead;
  const campaign = data?.campaign ? [data.campaign.medium, data.campaign.campaign, data.campaign.term, data.campaign.content].filter(Boolean).join(' · ') : '';
  return (
    <div className="space-y-6">
      <Card title="Follow-up">
        <LoadError error={lead.error} onRetry={lead.reload} />
        {!data && !lead.error && <Loading />}
        {data && (
          <div className="space-y-4">
            <Details
              items={[
                ['Stage', data.stage ? <StageBadge stage={data.stage} /> : 'Not a lead'],
                ['Next follow-up', data.followUpOn ? formatCalendarDate(data.followUpOn) : 'None'],
                ['Owner', data.owner?.name ?? 'Nobody'],
                ['Source', data.source ?? 'Unknown'],
                ...(campaign ? [['Campaign', campaign] as [string, string]] : []),
                ...(data.campaign?.referrer ? [['Came from', data.campaign.referrer] as [string, string]] : []),
                ...(data.stage === 'lost' && data.lostReason ? [['Lost because', data.lostReason] as [string, string]] : []),
              ]}
            />
            <LeadActions
              lead={data}
              onChanged={() => {
                lead.reload();
                timeline.reload();
                onChanged();
              }}
            />
          </div>
        )}
      </Card>
      <Card title="Timeline">
        <LoadError error={timeline.error} onRetry={timeline.reload} />
        {!timeline.data && !timeline.error && <Loading />}
        {timeline.data?.length === 0 && <EmptyState title="Nothing yet">Notes, calls, messages, bookings and visits are listed here.</EmptyState>}
        {timeline.data && timeline.data.length > 0 && (
          <ol aria-label="Timeline" className="divide-y divide-border">
            {timeline.data.map((entry) => (
              <li key={`${entry.kind}:${entry.id}`} className="py-3 text-sm first:pt-0 last:pb-0">
                <Entry entry={entry} />
                <p className="mt-0.5 text-xs text-muted">
                  {formatDateTime(entry.at, timezone)}
                  {entry.by && ` · ${entry.by}`}
                </p>
              </li>
            ))}
          </ol>
        )}
      </Card>
    </div>
  );
}

const bookingVerbs: Record<string, string> = { booked: 'Booked', waitlisted: 'Joined the waitlist for', canceled: 'Booked and canceled' };

function Entry({ entry }: { entry: TimelineEntry }) {
  const { kind, body, enquiry, stage, message, session } = entry;
  const written = body && <p className="mt-1 break-words whitespace-pre-wrap">{body}</p>;
  const classLink = session && (
    <>
      <Link href={`/schedule/sessions/${session.id}`} className="text-brand-ink underline">
        {session.name}
      </Link>
      , {formatDayTime(session.startsAt, session.timezone)} {session.trial && <Badge tone="info">Free trial</Badge>}
    </>
  );
  if (kind === 'stage' && stage) {
    return (
      <p>
        <span className="font-medium">Stage:</span> {stageName(stage.from)} → {stageName(stage.to)}
        {stage.reason && ` (${stage.reason})`}
      </p>
    );
  }
  if (kind === 'converted') return <p className="font-medium">Became a member</p>;
  if (kind === 'booking') return <p>{bookingVerbs[session?.status ?? 'booked']} {classLink}</p>;
  if (kind === 'checkin') return <p>{session ? <>Checked in to {classLink}</> : 'Checked in to open gym'}</p>;
  if (kind === 'received' && message) {
    return (
      <>
        <p className="font-medium">Wrote to the gym: {channels[message.channel].toLowerCase()}</p>
        {written}
      </>
    );
  }
  if (kind === 'message' && message) {
    return (
      <p className="break-words">
        <span className="font-medium">{channels[message.channel]}</span>
        {message.subject && `: ${message.subject}`} <span className="text-muted">({message.status})</span>
      </p>
    );
  }
  if (kind === 'enquiry' && enquiry) {
    return (
      <>
        <p className="font-medium">Sent the enquiry form</p>
        {written}
        <p className="mt-1 break-words text-muted">
          Typed in: {[enquiry.name, enquiry.email, enquiry.phone, enquiry.source && `source ${enquiry.source}`, enquiry.marketingOptIn && 'wants news and offers'].filter(Boolean).join(' · ')}
        </p>
      </>
    );
  }
  return (
    <>
      <p className="font-medium">{kind === 'call' ? 'Call' : 'Note'}</p>
      {written}
    </>
  );
}
