'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, failure, type Stocktake } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { useLoad } from '@/lib/hooks';
import { useLocations } from '@/lib/locations';
import { useStaff } from '@/lib/session';
import { Badge, Button, Card, Form, LoadState, Modal, PageHeader, RowLink, Select, Table, Td, Th } from '../../../ui';

const STATUS = {
  open: <Badge tone="warn">Under way</Badge>,
  finished: <Badge tone="good">Finished</Badge>,
  canceled: <Badge>Canceled</Badge>,
};

export default function StocktakesPage() {
  const { orgId, timezone } = useStaff();
  const router = useRouter();
  const path = { orgId };
  const stocktakes = useLoad<Stocktake[]>(() => api.GET('/v1/orgs/{orgId}/stocktakes', { params: { path } }), [orgId]);
  const locations = useLocations();
  const [starting, setStarting] = useState(false);
  return (
    <>
      <PageHeader title="Stocktakes" subtitle="Count what is really there, and correct the stock by the difference." actions={<Button onClick={() => setStarting(true)}>Start a stocktake</Button>} />
      <Card>
        <LoadState of={stocktakes} />
        {stocktakes.data?.length === 0 && <p className="text-sm text-muted">Nothing has been counted yet.</p>}
        {!!stocktakes.data?.length && (
          <Table
            caption="Stocktakes"
            head={
              <>
                <Th>Started</Th>
                <Th>Location</Th>
                <Th>By</Th>
                <Th>Counted</Th>
                <Th>Status</Th>
              </>
            }
          >
            {stocktakes.data.map((s) => (
              <tr key={s.id}>
                <Td>
                  <RowLink href={`/shop/stocktakes/${s.id}`} className="font-medium text-brand-ink underline">
                    {formatDateTime(s.createdAt, timezone)}
                  </RowLink>
                </Td>
                <Td>{s.location.name}</Td>
                <Td>{s.startedBy ?? '—'}</Td>
                <Td>{s.countedVariants}</Td>
                <Td>{STATUS[s.status]}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {starting && (
        <Modal title="Start a stocktake" onClose={() => setStarting(false)}>
          {!locations.data ? (
            <LoadState of={locations} retry />
          ) : !locations.data.length ? (
            <p className="text-sm">Stock is counted at a location. Add one in Settings first.</p>
          ) : (
            <Form
              submit="Start counting"
              onCancel={() => setStarting(false)}
              onSubmit={async (form) => {
                const locationId = String(form.get('locationId') ?? '');
                const result = await api.POST('/v1/orgs/{orgId}/stocktakes', { params: { path }, body: { locationId } });
                const message = failure(result, 'Could not start');
                if (message) return message;
                router.push(`/shop/stocktakes/${result.data!.id}`);
              }}
            >
              <p className="text-sm">The till can stay open. Each count is compared with the stock at the moment you write it down.</p>
              <Select label="Location" name="locationId">
                {locations.data.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </Select>
            </Form>
          )}
        </Modal>
      )}
    </>
  );
}
