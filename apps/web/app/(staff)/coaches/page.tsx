'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, failure, type Coach, type OrgMember } from '@/lib/api';
import { PayPeriods } from '@/components/coach-pay';
import { TimeOffCard } from '@/components/coach-time';
import { formatCalendarDate, todayIn } from '@/lib/format';
import { useLoad, useTab } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Avatar, Badge, Button, Card, EmptyState, ErrorNote, Form, LinkButton, Loading, Modal, PageHeader, Select, Table, Tabs, Td, Th } from '../../ui';

const TABS = [
  { id: 'coaches', label: 'Coaches', permission: 'member.read' },
  { id: 'time-off', label: 'Time off', permission: 'coach.manage' },
  { id: 'pay', label: 'Hours and pay', permission: 'payroll.read' },
] as const;

export default function CoachesPage() {
  const { orgId, can } = useStaff();
  const allowed = TABS.filter((t) => can(t.permission));
  const [wanted, setTab] = useTab(allowed, allowed[0]?.id ?? 'coaches');
  const tab = allowed.find((t) => t.id === wanted)?.id;
  const [adding, setAdding] = useState(false);
  const read = can('member.read');
  const coaches = useLoad<Coach[]>(read ? () => api.GET('/v1/orgs/{orgId}/coaches', { params: { path: { orgId } } }) : null, [orgId, read]);

  return (
    <>
      <PageHeader title="Coaches" actions={tab === 'coaches' && can('coach.manage') && <Button onClick={() => setAdding(true)}>Add a coach</Button>} />
      <Tabs tabs={allowed} value={wanted} onChange={setTab} label="Coaches views" />
      {tab === 'coaches' && (
        <Card>
          <ErrorNote>{coaches.error}</ErrorNote>
          {!coaches.data && !coaches.error && <Loading />}
          {coaches.data?.length === 0 && <EmptyState title="No coaches yet">Anyone on your staff can be a coach. Invite them on the Settings page first, then add them here.</EmptyState>}
          {coaches.data && coaches.data.length > 0 && <CoachTable coaches={coaches.data} />}
        </Card>
      )}
      {tab === 'time-off' && coaches.data && <TimeOffCard coaches={coaches.data.filter((c) => c.active)} />}
      {tab === 'pay' && <PayPeriods />}
      {adding && coaches.data && <AddCoachDialog existing={coaches.data} onClose={() => setAdding(false)} />}
    </>
  );
}

function CoachTable({ coaches }: { coaches: Coach[] }) {
  const { can, timezone } = useStaff();
  const today = todayIn(timezone);
  return (
    <Table
      caption="Coaches"
      head={
        <>
          <Th>Name</Th>
          <Th>Leads</Th>
          <Th>Qualifications</Th>
          <Th>Hours</Th>
        </>
      }
    >
      {coaches.map((c) => (
        <tr key={c.userId}>
          <Td>
            <span className="inline-flex items-center gap-2.5">
              <Avatar name={c.name} size="sm" />
              <span>
                {can('coach.manage') || can('payroll.read') ? (
                  <Link href={`/coaches/${c.userId}`} className="font-medium text-brand-ink underline">
                    {c.name}
                  </Link>
                ) : (
                  <span className="font-medium">{c.name}</span>
                )}{' '}
                {!c.active && <Badge>Not coaching</Badge>}
              </span>
            </span>
          </Td>
          <Td>{c.classTypes === null ? 'Every class' : c.classTypes.map((t) => t.name).join(', ') || 'Only classes without a type'}</Td>
          <Td>
            {c.qualifications.length === 0 && <span className="text-muted">None on record</span>}
            <span className="inline-block align-top">
              {c.qualifications.map((q, i) => (
                <span key={i} className="block">
                  {q.name}
                  {q.expiresOn && (
                    <span className={q.expiresOn < today ? 'text-danger' : 'text-muted'}>
                      , {q.expiresOn < today ? 'lapsed' : 'until'} {formatCalendarDate(q.expiresOn)}
                    </span>
                  )}
                </span>
              ))}
            </span>
          </Td>
          <Td>{c.hasHours ? 'Given' : <span className="text-muted">Not given</span>}</Td>
        </tr>
      ))}
    </Table>
  );
}

function AddCoachDialog({ existing, onClose }: { existing: Coach[]; onClose: () => void }) {
  const { orgId } = useStaff();
  const router = useRouter();
  const members = useLoad<OrgMember[]>(() => api.GET('/v1/orgs/{orgId}/members', { params: { path: { orgId } } }), [orgId]);
  const choices = (members.data ?? []).filter((m) => !existing.some((c) => c.userId === m.user.id));
  return (
    <Modal title="Add a coach" onClose={onClose}>
      <ErrorNote>{members.error}</ErrorNote>
      {!members.data && !members.error && <Loading />}
      {members.data && choices.length === 0 && (
        <EmptyState title="Everyone on your staff is a coach already" action={<LinkButton href="/settings">Open settings</LinkButton>}>
          Invite someone to your staff first.
        </EmptyState>
      )}
      {choices.length > 0 && (
        <Form
          submit="Add coach"
          onCancel={onClose}
          onSubmit={async (form) => {
            const member = choices.find((m) => m.user.id === form.get('userId'))!;
            const result = await api.PUT('/v1/orgs/{orgId}/coaches/{userId}', {
              params: { path: { orgId, userId: member.user.id } },
              body: { name: member.user.name, photoUrl: null, bio: null, active: true, classTypeIds: null },
            });
            const message = failure(result, 'Could not add the coach');
            if (message) return message;
            router.push(`/coaches/${member.user.id}`);
          }}
        >
          <Select label="Staff member" name="userId" hint="You can fill in their profile next.">
            {choices.map((m) => (
              <option key={m.user.id} value={m.user.id}>
                {m.user.name}
              </option>
            ))}
          </Select>
        </Form>
      )}
    </Modal>
  );
}
