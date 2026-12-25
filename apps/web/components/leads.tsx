'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { api, failure, newRequestId, type Lead, type OrgMember, type TimelineEntry, type Trial, type TrialLinkIssued } from '@/lib/api';
import { addDays, formatCalendarDate, formatDateTime, formatDayTime, fullName, text, todayIn } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Badge, Button, Card, Checkbox, Details, EmptyState, Field, Form, LinkButton, LoadError, Loading, Modal, Notice, Select, Textarea, type Tone } from '@/app/ui';
import { InviteLink } from './invites';
import { channelLabels } from './messages';
import { Composer } from './person-messages';

export type Stage = NonNullable<Lead['stage']>;
export const stageLabels: Record<Stage, string> = { new: 'New', contacted: 'Contacted', trial_booked: 'Trial booked', won: 'Won', lost: 'Lost' };
const stageTones: Record<Stage, Tone> = { new: 'info', contacted: 'neutral', trial_booked: 'warn', won: 'good', lost: 'bad' };
const stageName = (stage: string) => stageLabels[stage as Stage] ?? stage;

const statusOf = (trial: NonNullable<Lead['trial']>) => {
  if (trial.checkedIn) return 'came';
  if (trial.status === 'canceled') return 'canceled';
  return new Date(trial.startsAt).getTime() < Date.now() ? 'did not check in' : 'booked';
};

// One lead -----------------------------------------------------------------------

type Open = 'log' | 'message' | 'trial' | 'member' | 'lost' | 'edit';

/** Everything staff do with a lead, without leaving the page they are on. */
export function LeadActions({ lead, onChanged }: { lead: Lead; onChanged: () => void }) {
  const { can } = useStaff();
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  const done = () => {
    close();
    onChanged();
  };
  const manage = can('people.manage');
  const isLead = lead.status === 'lead';
  const button = (id: Open, label: string, allowed: boolean) =>
    allowed && (
      <Button small variant="secondary" onClick={() => setOpen(id)}>
        {label}
      </Button>
    );
  const name = fullName(lead);
  const modals: Record<Open, { title: string; body: ReactNode; wide?: boolean }> = {
    log: { title: `Log a note or call: ${name}`, body: <LogForm lead={lead} onDone={done} onCancel={close} /> },
    message: { title: `Send ${lead.firstName} a message`, body: <Composer person={lead} onChanged={() => undefined} onClose={done} />, wide: true },
    trial: { title: `Free trial for ${name}`, body: <BookTrial lead={lead} onDone={done} onCancel={close} /> },
    member: { title: `Make ${name} a member`, body: <MakeMember lead={lead} onDone={done} /> },
    lost: { title: `Mark ${name} as lost`, body: <MarkLost lead={lead} onDone={done} onCancel={close} /> },
    edit: { title: `Edit lead: ${name}`, body: <EditLead lead={lead} onDone={done} onCancel={close} /> },
  };
  const shown = open && modals[open];

  return (
    <div className="flex flex-wrap gap-2">
      {button('log', 'Log', manage)}
      {button('message', 'Message', can('message.send'))}
      {button('trial', 'Book trial', isLead && can('attendance.manage'))}
      {button('member', 'Make member', isLead && manage)}
      {button('lost', 'Mark lost', isLead && manage && lead.stage !== 'lost')}
      {button('edit', 'Edit', manage)}
      {shown && (
        // A message can move the lead to another list, so the page is refreshed only after its outcome has been read.
        <Modal title={shown.title} onClose={open === 'message' ? done : close} wide={shown.wide ?? false}>
          {shown.body}
        </Modal>
      )}
    </div>
  );
}

interface FormProps {
  lead: Lead;
  onDone: () => void;
  onCancel: () => void;
}

/** When to get in touch next, with the usual answers one click away. */
function FollowUpField({ initial }: { initial: string }) {
  const { timezone } = useStaff();
  const [value, setValue] = useState(initial);
  const today = todayIn(timezone);
  return (
    <div>
      <Field label="Next follow-up (optional)" name="followUpOn" type="date" value={value} onChange={(event) => setValue(event.target.value)} />
      <div className="mt-2 flex flex-wrap gap-2">
        {([['Tomorrow', 1], ['In 3 days', 3], ['In a week', 7]] as const).map(([label, days]) => (
          <Button key={label} small variant="ghost" onClick={() => setValue(addDays(today, days))}>
            {label}
          </Button>
        ))}
        {value && (
          <Button small variant="ghost" onClick={() => setValue('')}>
            None
          </Button>
        )}
      </div>
    </div>
  );
}

function LogForm({ lead, onDone, onCancel }: FormProps) {
  const { orgId, timezone } = useStaff();
  // One id per entry: pressing Save again after a lost answer does not log it twice.
  const [requestId] = useState(newRequestId);
  // Whatever is logged now answers a follow-up that was due.
  const initial = lead.followUpOn && lead.followUpOn > todayIn(timezone) ? lead.followUpOn : '';
  return (
    <Form
      submit="Save"
      onCancel={onCancel}
      onSubmit={async (form) => {
        const result = await api.POST('/v1/orgs/{orgId}/people/{personId}/activities', {
          params: { path: { orgId, personId: lead.id } },
          body: { requestId, kind: form.get('kind') === 'call' ? 'call' : 'note', body: text(form, 'body') ?? '', followUpOn: text(form, 'followUpOn') ?? null },
        });
        const message = failure(result, 'Could not save this');
        if (message) return message;
        onDone();
      }}
    >
      <fieldset className="flex gap-6 text-sm">
        <legend className="mb-1 font-medium">What was it?</legend>
        <label className="flex items-center gap-2">
          <input type="radio" name="kind" value="call" defaultChecked className="accent-(--oj-brand)" /> Call
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="kind" value="note" className="accent-(--oj-brand)" /> Note
        </label>
      </fieldset>
      <Textarea label="What happened" name="body" required rows={3} maxLength={5000} />
      <FollowUpField initial={initial} />
    </Form>
  );
}

function BookTrial({ lead, onDone, onCancel }: FormProps) {
  const { orgId, can } = useStaff();
  const path = { orgId, personId: lead.id };
  const [link, setLink] = useState<TrialLinkIssued>();
  const trial = useLoad<Trial>(() => api.GET('/v1/orgs/{orgId}/people/{personId}/trial', { params: { path } }), [orgId, lead.id]);
  const { data } = trial;

  if (link) {
    return (
      <div className="space-y-4 text-sm">
        <InviteLink emailed={link.emailed} url={link.url} email={lead.email ?? ''} name={lead.firstName} />
        <Button onClick={onDone}>Done</Button>
      </div>
    );
  }
  if (!data) return trial.error ? <LoadError error={trial.error} onRetry={trial.reload} /> : <Loading />;
  return (
    <div className="space-y-6">
      {data.bookings.length > 0 && (
        <Notice>
          Booked: {data.bookings.map((b) => `${b.session.name}, ${formatDayTime(b.session.startsAt, b.session.timezone)}`).join('; ')}
        </Notice>
      )}
      {data.refusal && (
        <>
          <p className="text-sm">{data.refusal.message}</p>
          {data.refusal.reason === 'trial_off' && can('org.update') && <LinkButton href="/settings#leads">Open settings</LinkButton>}
        </>
      )}
      {!data.refusal && data.sessions.length === 0 && <EmptyState title="No class to book">None of the classes a free trial includes has a free place right now.</EmptyState>}
      {data.sessions.length > 0 && (
        <Form
          submit="Book class"
          busy="Booking…"
          onCancel={onCancel}
          onSubmit={async (form) => {
            const result = await api.POST('/v1/orgs/{orgId}/people/{personId}/trial', {
              params: { path },
              body: { sessionId: String(form.get('sessionId')), signLater: form.get('signLater') !== null },
            });
            const message = failure(result, 'Could not book the class');
            if (message) return message;
            onDone();
          }}
        >
          <Select label="Class" name="sessionId" required defaultValue="">
            <option value="">Choose a class</option>
            {data.sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {formatDayTime(s.startsAt, s.timezone)} · {s.name}
              </option>
            ))}
          </Select>
          {data.documents.length > 0 && (
            <Checkbox
              name="signLater"
              defaultChecked
              label="Sign the waiver on arrival"
              hint={`Not signed yet: ${data.documents.map((d) => d.name).join(', ')}. They are asked for it at check-in.`}
            />
          )}
        </Form>
      )}
      {!data.refusal && can('people.manage') && (
        <div className="border-t border-border pt-4">
          <p className="mb-3 text-sm text-muted">Or let {lead.firstName} choose a class and sign the waiver online.</p>
          <Form
            submit="Send a link instead"
            busy="Sending…"
            variant="secondary"
            onSubmit={async () => {
              const result = await api.POST('/v1/orgs/{orgId}/people/{personId}/trial-link', { params: { path } });
              const message = failure(result, 'Could not send the link');
              if (message) return message;
              setLink(result.data);
            }}
          >
            {null}
          </Form>
        </div>
      )}
    </div>
  );
}

function MakeMember({ lead, onDone }: { lead: Lead; onDone: () => void }) {
  const { orgId, can } = useStaff();
  return (
    <div className="space-y-5 text-sm">
      {can('billing.read') && (
        <div>
          <p className="mb-2">Sell {lead.firstName} a membership or class pack. That makes them a member.</p>
          <LinkButton href={`/people/${lead.id}?tab=memberships`} variant="primary">
            Choose a plan
          </LinkButton>
        </div>
      )}
      <div className="border-t border-border pt-4 first:border-0 first:pt-0">
        <p className="mb-2">Or set them to active without a plan, for example when they pay another way.</p>
        <Form
          submit="Set to active"
          variant="secondary"
          onSubmit={async () => {
            const result = await api.PATCH('/v1/orgs/{orgId}/people/{personId}', { params: { path: { orgId, personId: lead.id } }, body: { status: 'active' } });
            const message = failure(result, 'Could not change the status');
            if (message) return message;
            onDone();
          }}
        >
          {null}
        </Form>
      </div>
    </div>
  );
}

const saveLead = async (orgId: string, personId: string, body: NonNullable<Parameters<typeof patchLead>[2]>) => failure(await patchLead(orgId, personId, body), 'Could not save the lead');
const patchLead = (
  orgId: string,
  personId: string,
  body: { stage?: Exclude<Stage, 'won'>; lostReason?: string | null; source?: string | null; ownerUserId?: string | null; followUpOn?: string | null },
) => api.PATCH('/v1/orgs/{orgId}/people/{personId}/lead', { params: { path: { orgId, personId } }, body });

const LOST_REASONS = ['Too expensive', 'Too far away', 'Times do not suit', 'Chose another gym', 'No answer'];

function MarkLost({ lead, onDone, onCancel }: FormProps) {
  const { orgId } = useStaff();
  return (
    <Form
      submit="Mark as lost"
      onCancel={onCancel}
      onSubmit={async (form) => {
        const message = await saveLead(orgId, lead.id, { stage: 'lost', lostReason: text(form, 'lostReason') ?? null });
        if (message) return message;
        onDone();
      }}
    >
      <Field label="Reason (optional)" name="lostReason" maxLength={200} list="lost-reasons" autoComplete="off" hint="Follow-ups stop. If they write again, they come back as a new lead." />
      <datalist id="lost-reasons">
        {LOST_REASONS.map((reason) => (
          <option key={reason} value={reason} />
        ))}
      </datalist>
    </Form>
  );
}

function EditLead({ lead, onDone, onCancel }: FormProps) {
  const { orgId } = useStaff();
  const staff = useStaffList();
  const isLead = lead.status === 'lead';
  return (
    <Form
      submit="Save lead"
      onCancel={onCancel}
      onSubmit={async (form) => {
        const message = await saveLead(orgId, lead.id, {
          ...(isLead ? { stage: String(form.get('stage')) as Exclude<Stage, 'won'> } : {}),
          source: text(form, 'source') ?? null,
          ...(form.has('ownerUserId') ? { ownerUserId: text(form, 'ownerUserId') ?? null } : {}),
          followUpOn: text(form, 'followUpOn') ?? null,
        });
        if (message) return message;
        onDone();
      }}
    >
      {isLead && (
        <Select label="Stage" name="stage" defaultValue={lead.stage!} hint="Won is not in the list: use “Make member”.">
          {(['new', 'contacted', 'trial_booked', 'lost'] as const).map((stage) => (
            <option key={stage} value={stage}>
              {stageLabels[stage]}
            </option>
          ))}
        </Select>
      )}
      <OwnerSelect key={staff.length} staff={staff} lead={lead} />
      <Field label="Source (optional)" name="source" maxLength={60} defaultValue={lead.source ?? ''} autoComplete="off" />
      <FollowUpField initial={lead.followUpOn ?? ''} />
    </Form>
  );
}

/** Who can own a lead: everyone the signed-in user may see, or at least themselves. */
export function useStaffList(): Array<{ id: string; name: string }> {
  const { orgId, me, can } = useStaff();
  const allowed = can('member.read');
  const members = useLoad<OrgMember[]>(allowed ? () => api.GET('/v1/orgs/{orgId}/members', { params: { path: { orgId } } }) : null, [orgId, allowed]);
  return allowed ? (members.data ?? []).map((m) => ({ id: m.user.id, name: m.user.name })) : [{ id: me.user.id, name: me.user.name }];
}

function OwnerSelect({ staff, lead }: { staff: Array<{ id: string; name: string }>; lead: Lead }) {
  if (!staff.length) return null;
  const { owner } = lead;
  const options = owner && !staff.some((s) => s.id === owner.id) ? [owner, ...staff] : staff;
  return (
    <Select label="Owner" name="ownerUserId" defaultValue={owner?.id ?? ''}>
      <option value="">Nobody</option>
      {options.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
    </Select>
  );
}

/** A lead as a card: who they are, what they asked, where it stands and what to do. */
export function LeadCard({ lead, today, onChanged, showStage = true }: { lead: Lead; today: string; onChanged: () => void; showStage?: boolean }) {
  const { timezone } = useStaff();
  return (
    <article aria-label={fullName(lead)} className="space-y-3 rounded-lg border border-border bg-surface p-4 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <Link href={`/people/${lead.id}?tab=activity`} className="text-base font-medium break-words text-brand-ink underline">
            {fullName(lead)}
          </Link>
          <p className="flex flex-wrap gap-x-3 text-muted">
            {lead.email && (
              <a href={`mailto:${encodeURIComponent(lead.email)}`} className="break-all underline">
                {lead.email}
              </a>
            )}
            {lead.phone && (
              <a href={`tel:${lead.phone.replace(/[^\d+]/g, '')}`} className="underline">
                {lead.phone}
              </a>
            )}
          </p>
        </div>
        <span className="flex flex-wrap gap-2">
          {showStage && lead.stage && <Badge tone={stageTones[lead.stage]}>{stageLabels[lead.stage]}</Badge>}
          {showStage && !lead.stage && <Badge>Not a lead</Badge>}
          {lead.followUpOn && (
            <Badge tone={lead.followUpOn < today ? 'bad' : lead.followUpOn === today ? 'warn' : 'neutral'}>
              {lead.followUpOn === today ? 'Follow up today' : `Follow up ${lead.followUpOn < today ? 'was due ' : ''}${formatCalendarDate(lead.followUpOn)}`}
            </Badge>
          )}
        </span>
      </div>
      {lead.enquiry?.message && <p className="line-clamp-4 border-l-2 border-border pl-3 break-words whitespace-pre-wrap">{lead.enquiry.message}</p>}
      {lead.trial && (
        <p>
          <span className="font-medium">Free trial:</span> {lead.trial.name}, {formatDayTime(lead.trial.startsAt, lead.trial.timezone)} ({statusOf(lead.trial)})
        </p>
      )}
      {lead.stage === 'lost' && lead.lostReason && (
        <p>
          <span className="font-medium">Lost:</span> {lead.lostReason}
        </p>
      )}
      {lead.samePhone.length > 0 && (
        <p className="text-warning">
          Same phone number as{' '}
          {lead.samePhone.map((p, i) => (
            <span key={p.id}>
              {i > 0 && ', '}
              <Link href={`/people/${p.id}?tab=activity`} className="underline">
                {p.name}
              </Link>
            </span>
          ))}
        </p>
      )}
      <p className="text-xs text-muted">
        {[lead.source ?? 'Source unknown', lead.owner?.name ?? 'No owner', `Added ${formatDateTime(lead.createdAt, timezone)}`].join(' · ')}
      </p>
      <LeadActions lead={lead} onChanged={onChanged} />
    </article>
  );
}

// Activity on a person's page -------------------------------------------------------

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
                ['Stage', data.stage ? <Badge tone={stageTones[data.stage]}>{stageLabels[data.stage]}</Badge> : 'Not a lead'],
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
  if (kind === 'message' && message) {
    return (
      <p className="break-words">
        <span className="font-medium">{channelLabels[message.channel]}</span>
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
