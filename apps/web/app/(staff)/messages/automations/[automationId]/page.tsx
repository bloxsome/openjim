'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { Counts, usePlans } from '@/components/audience';
import { AutomationEditor } from '@/components/automation-editor';
import { AutomationRuns, AutomationSummary, AutomationSwitch, triggerWords } from '@/components/automations';
import { MessageLog } from '@/components/messages';
import { api, failure, type Automation } from '@/lib/api';
import { useLoad, usePoll } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Card, LoadError, Loading } from '../../../../ui';

export default function AutomationPage() {
  const { automationId } = useParams<{ automationId: string }>();
  const router = useRouter();
  const { orgId, can } = useStaff();
  const manage = can('message.manage');
  const path = { orgId, automationId };
  const [dirty, setDirty] = useState(false);
  const plans = usePlans();
  const automation = useLoad<Automation>(() => api.GET('/v1/orgs/{orgId}/automations/{automationId}', { params: { path } }), [orgId, automationId]);
  const a = automation.data;
  usePoll(a?.status === 'active', automation, 10_000);

  // Kept up when a refresh fails, so that a lost connection does not throw away what is being edited.
  const [latest, setLatest] = useState<Automation>();
  if (a && a !== latest) setLatest(a);
  const shown = a ?? (latest?.id === automationId ? latest : undefined);
  const refresh = JSON.stringify(shown?.counts);

  return (
    <div className="space-y-6">
      <p className="text-sm">
        <Link href="/messages/automations" className="text-brand-ink underline">
          ← Automations
        </Link>
      </p>
      <LoadError error={automation.error} onRetry={automation.reload} />
      {!shown && !automation.error && <Loading />}
      {shown && (
        <>
          <div>
            <h2 className="text-lg font-semibold break-words">{shown.name}</h2>
            <p className="mt-1 text-sm text-muted">{triggerWords(shown.trigger)}</p>
          </div>
          <Card>
            <div className="space-y-4">
              <AutomationSwitch
                automation={shown}
                disabled={dirty}
                onChanged={automation.set}
                hint={
                  dirty
                    ? 'Save your changes below first.'
                    : shown.status === 'active'
                      ? 'Pausing cancels its messages that have not gone out. People keep their place and go on when you switch it on again; messages more than a day late are passed over.'
                      : 'Nothing is sent while it is paused. Once switched on, it takes in people the trigger happens to from then on, not those from before.'
                }
              />
              <Counts counts={shown.counts} />
            </div>
          </Card>
          {manage ? <AutomationEditor key={shown.id} automation={shown} onSaved={automation.set} onDirty={setDirty} /> : <AutomationSummary automation={shown} plans={plans.data} />}
          <AutomationRuns automation={shown} />
          <Card title="Messages sent">
            <MessageLog automationId={shown.id} refresh={refresh} empty="Messages from this automation are listed here." />
          </Card>
          {manage && (
            <ActionButton
              variant="danger"
              confirm={{
                title: `Delete “${shown.name}”?`,
                body: 'Messages that have not gone out are canceled, and the list of people who went through it is lost. Its templates stay. This cannot be undone.',
                action: 'Delete automation',
              }}
              onAction={async () => {
                const result = await api.DELETE('/v1/orgs/{orgId}/automations/{automationId}', { params: { path } });
                const message = failure(result, 'Could not delete the automation');
                if (message) return message;
                router.replace('/messages/automations');
              }}
            >
              Delete automation
            </ActionButton>
          )}
        </>
      )}
    </div>
  );
}
