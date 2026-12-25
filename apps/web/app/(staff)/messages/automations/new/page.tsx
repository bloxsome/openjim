'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AutomationEditor } from '@/components/automation-editor';
import { useStaff } from '@/lib/session';
import { ErrorNote, Notice } from '../../../../ui';

export default function NewAutomationPage() {
  const router = useRouter();
  const { can } = useStaff();
  if (!can('message.manage')) return <ErrorNote>Your role does not let you create automations.</ErrorNote>;
  return (
    <div className="space-y-6">
      <p className="text-sm">
        <Link href="/messages/automations" className="text-brand-ink underline">
          ← Automations
        </Link>
      </p>
      <h2 className="text-lg font-semibold">New automation</h2>
      <Notice>It is created paused. Nothing is sent until you switch it on.</Notice>
      <AutomationEditor onSaved={(created) => router.replace(`/messages/automations/${created.id}`)} />
    </div>
  );
}
