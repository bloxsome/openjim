'use client';

import Link from 'next/link';
import { Fragment, useState } from 'react';
import { api, type Checkin, type Location, type OrgMember, type Person } from '@/lib/api';
import { formatDateTime, fullName } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Badge, Card, EmptyState, ErrorNote, Loading, Table, Td, Th } from '@/app/ui';
import { CheckInButton, problemWords } from './checkin';
import { CredentialsCard } from './credentials';
import { LocationSelect } from './schedule';

export function CheckinsTab({ person }: { person: Person }) {
  const { orgId, can } = useStaff();
  const checkins = useLoad<Checkin[]>(
    () => api.GET('/v1/orgs/{orgId}/people/{personId}/checkins', { params: { path: { orgId, personId: person.id } } }),
    [orgId, person.id],
  );
  const locations = useLoad<Location[]>(() => api.GET('/v1/orgs/{orgId}/locations', { params: { path: { orgId } } }), [orgId]);
  const byId = new Map((locations.data ?? []).map((l) => [l.id, l]));
  const [chosen, setLocation] = useState<string>();
  const location = chosen ?? locations.data?.[0]?.id ?? '';
  const members = useLoad<OrgMember[]>(can('member.read') ? () => api.GET('/v1/orgs/{orgId}/members', { params: { path: { orgId } } }) : null, [orgId, can]);
  const staffName = (userId: string) => members.data?.find((m) => m.user.id === userId)?.user.name;
  const methodNames: Record<Checkin['method'], string> = { staff: 'By staff', app: 'Self check-in', kiosk: 'Kiosk' };

  return (
    <div className="space-y-6">
      {can('attendance.manage') && locations.data && locations.data.length > 0 && (
        <Card title="Open-gym check-in">
          <div className="space-y-3">
            <p className="text-sm text-muted">
              Records a visit without a class or coach. For a class or appointment, use the Front desk page.
            </p>
            <div className="max-w-sm">
              <LocationSelect locations={locations.data} value={location} onChange={setLocation} />
            </div>
            <CheckInButton target={{ personId: person.id, locationId: location }} name={fullName(person)} onDone={checkins.reload} small={false} />
          </div>
        </Card>
      )}
      {can('attendance.manage') && <CredentialsCard person={person} />}
      <Card title="Check-in history">
        <ErrorNote>{checkins.error}</ErrorNote>
        {!checkins.data && !checkins.error && <Loading />}
        {checkins.data?.length === 0 && (
          <EmptyState title="No check-ins yet">Check-ins appear here when {person.firstName} is checked in to a class or an open-gym visit.</EmptyState>
        )}
        {checkins.data && checkins.data.length > 0 && (
          <>
            <Table
              caption="Check-ins"
              head={
                <>
                  <Th>When</Th>
                  <Th>Location</Th>
                  <Th>For</Th>
                  <Th>How</Th>
                </>
              }
            >
              {checkins.data.map((c) => {
                const location = byId.get(c.locationId);
                return (
                  <tr key={c.id}>
                    <Td className="whitespace-nowrap">{formatDateTime(c.checkedInAt, location?.timezone)}</Td>
                    <Td>{location?.name ?? '—'}</Td>
                    <Td>
                      {c.sessionId ? (
                        <Link href={`/schedule/sessions/${c.sessionId}`} className="text-brand-ink underline">
                          Class
                        </Link>
                      ) : c.appointmentId ? (
                        'Appointment'
                      ) : (
                        'Open gym'
                      )}
                    </Td>
                    <Td>
                      {methodNames[c.method]}
                      {c.problems.map((problem) => (
                        <Fragment key={problem}>
                          {' '}
                          <Badge tone="warn">{problemWords[problem]}</Badge>
                        </Fragment>
                      ))}
                      {c.overrideReason && (
                        <span className="block text-xs text-muted">
                          Let in{c.overriddenByUserId && can('member.read') && ` by ${staffName(c.overriddenByUserId) ?? 'former staff'}`}: {c.overrideReason}
                        </span>
                      )}
                    </Td>
                  </tr>
                );
              })}
            </Table>
            <p className="mt-3 text-xs text-muted">The 100 most recent check-ins, in each location’s local time.</p>
          </>
        )}
      </Card>
    </div>
  );
}
