'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { countWords } from '@/components/audience';
import { AutomationSwitch, triggerWords } from '@/components/automations';
import { api, failure, type Automation, type AutomationPreset } from '@/lib/api';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ActionButton, Button, Card, EmptyState, ErrorNote, LinkButton, LoadError, Loading, Modal, Table, Td, Th } from '../../../ui';

export default function AutomationsPage() {
  const { orgId, can } = useStaff();
  const manage = can('message.manage');
  const [choosing, setChoosing] = useState(false);
  const automations = useLoad<Automation[]>(() => api.GET('/v1/orgs/{orgId}/automations', { params: { path: { orgId } } }), [orgId]);
  const { data } = automations;
  const start = (small: boolean) =>
    manage && (
      <span className="flex flex-wrap justify-center gap-2">
        <Button small={small} onClick={() => setChoosing(true)}>
          Start from a preset
        </Button>
        <LinkButton small={small} href="/messages/automations/new">
          Start empty
        </LinkButton>
      </span>
    );

  return (
    <Card title="Automations" actions={data && data.length > 0 && start(true)}>
      <LoadError error={automations.error} onRetry={automations.reload} />
      {!data && !automations.error && <Loading />}
      {data?.length === 0 && (
        <EmptyState title="No automations yet" action={start(false)}>
          An automation sends your templates by itself when something happens, such as a welcome to every new member.
        </EmptyState>
      )}
      {data && data.length > 0 && (
        <Table
          caption="Automations"
          head={
            <>
              <Th>Name</Th>
              <Th>Starts when</Th>
              <Th>People</Th>
              <Th>Messages</Th>
              <Th>On or off</Th>
            </>
          }
        >
          {data.map((a) => (
            <tr key={a.id}>
              <Td className="max-w-xs">
                <Link href={`/messages/automations/${a.id}`} className="font-medium break-words text-brand-ink underline">
                  {a.name}
                </Link>
              </Td>
              <Td className="max-w-xs">{triggerWords(a.trigger)}</Td>
              <Td>
                {a.runs.active} in it now, {a.runs.finished} been through it
              </Td>
              <Td>{countWords(a.counts)}</Td>
              <Td>
                <span className="inline-block align-top">
                  <AutomationSwitch hideLabel automation={a} onChanged={(saved) => automations.set(data.map((x) => (x.id === a.id ? saved : x)))} />
                </span>
              </Td>
            </tr>
          ))}
        </Table>
      )}
      {choosing && (
        <Modal title="Start from a preset" onClose={() => setChoosing(false)} wide>
          <Presets />
        </Modal>
      )}
    </Card>
  );
}

function Presets() {
  const router = useRouter();
  const { orgId } = useStaff();
  const presets = useLoad<AutomationPreset[]>(() => api.GET('/v1/orgs/{orgId}/automation-presets', { params: { path: { orgId } } }), [orgId]);
  return (
    <div className="space-y-3 text-sm">
      <p className="text-muted">
        You get your own copy of the automation and its templates to change as you like. It starts paused: nothing is sent until you switch it on.
      </p>
      <ErrorNote>{presets.error}</ErrorNote>
      {!presets.data && !presets.error && <Loading />}
      <ul aria-label="Presets" className="divide-y divide-border">
        {presets.data?.map((preset) => (
          <li key={preset.key} className="flex flex-wrap items-start justify-between gap-3 py-3">
            <div className="min-w-0 flex-1 basis-60">
              <p className="font-medium">{preset.name}</p>
              <p className="text-muted">{preset.description}</p>
            </div>
            <ActionButton
              busy="Copying…"
              onAction={async () => {
                const result = await api.POST('/v1/orgs/{orgId}/automations/from-preset', { params: { path: { orgId } }, body: { preset: preset.key } });
                const message = failure(result, 'Could not copy the preset');
                if (message) return message;
                router.push(`/messages/automations/${result.data!.id}`);
              }}
            >
              Use this
            </ActionButton>
          </li>
        ))}
      </ul>
    </div>
  );
}
