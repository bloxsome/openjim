'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { CoachPhoto, CoachProfileCard, QualificationsCard } from '@/components/coach-profile';
import { PrivateCard } from '@/components/coach-pay';
import { HoursCard } from '@/components/coach-time';
import { api, type Coach } from '@/lib/api';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { Badge, ErrorNote, Loading, PageHeader } from '../../../ui';

export default function CoachPage() {
  const { userId } = useParams<{ userId: string }>();
  const { orgId, can } = useStaff();
  const coaches = useLoad<Coach[]>(() => api.GET('/v1/orgs/{orgId}/coaches', { params: { path: { orgId } } }), [orgId]);
  const coach = coaches.data?.find((c) => c.userId === userId);
  const manage = can('coach.manage');
  const saved = (next: Coach) => coaches.set(coaches.data!.map((c) => (c.userId === next.userId ? next : c)));

  return (
    <>
      <p className="mb-2 text-sm">
        <Link href="/coaches" className="text-brand-ink underline">
          ← Coaches
        </Link>
      </p>
      {!coaches.data && !coaches.error && <Loading />}
      <ErrorNote>{coaches.error ?? (coaches.data && !coach ? 'This person is not a coach.' : undefined)}</ErrorNote>
      {coach && (
        <>
          <PageHeader
            title={
              <span className="flex items-center gap-3">
                <CoachPhoto coach={coach} size="h-12 w-12" />
                <span className="min-w-0">
                  {coach.name} {!coach.active && <Badge>Not coaching</Badge>}
                </span>
              </span>
            }
            subtitle={coach.email}
          />
          <div className="space-y-6">
            {manage && <CoachProfileCard coach={coach} onSaved={saved} />}
            {manage && <QualificationsCard coach={coach} onSaved={saved} />}
            {(manage || can('schedule.manage')) && <HoursCard userId={userId} editable={manage} />}
            {can('payroll.read') && <PrivateCard userId={userId} />}
          </div>
        </>
      )}
    </>
  );
}
