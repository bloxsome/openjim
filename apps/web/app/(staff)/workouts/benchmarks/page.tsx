'use client';

import { SCORING_LABELS } from '@openjim/training';
import { useState } from 'react';
import { PartView } from '@/components/training';
import { useBenchmarks } from '@/components/training-lists';
import { api, failure, type Benchmark } from '@/lib/api';
import { formatCalendarDate, text } from '@/lib/format';
import { useStaff } from '@/lib/session';
import { Button, Card, EmptyState, Field, Form, LoadError, Loading, Modal, PageHeader, Table, Td, Th } from '../../../ui';

export default function BenchmarksPage() {
  const { orgId, can } = useStaff();
  const manage = can('workout.manage');
  const benchmarks = useBenchmarks();
  const [renaming, setRenaming] = useState<Benchmark>();
  const [viewing, setViewing] = useState<Benchmark>();
  const { data } = benchmarks;
  return (
    <>
      <PageHeader title="Benchmarks" subtitle="Workouts you repeat, so that members can see how they have improved" />
      <Card>
        <LoadError error={benchmarks.error} onRetry={benchmarks.reload} />
        {!data && !benchmarks.error && <Loading />}
        {data?.length === 0 && (
          <EmptyState title="No benchmarks yet">While editing a workout, use “Make this a benchmark” on the part you want to repeat.</EmptyState>
        )}
        {data && data.length > 0 && (
          <Table
            caption="Benchmarks"
            head={
              <>
                <Th>Name</Th>
                <Th>Scored by</Th>
                <Th>Times programmed</Th>
                <Th>Last</Th>
                <Th>
                  <span className="sr-only">Actions</span>
                </Th>
              </>
            }
          >
            {data.map((b) => (
              <tr key={b.id}>
                <Td className="font-medium">{b.name}</Td>
                <Td>{SCORING_LABELS[b.scoring]}</Td>
                <Td>{b.timesUsed}</Td>
                <Td>{b.lastDate ? formatCalendarDate(b.lastDate) : 'Never'}</Td>
                <Td>
                  <span className="flex flex-wrap gap-2">
                    {b.latest && (
                      <Button small variant="secondary" aria-label={`View ${b.name}`} onClick={() => setViewing(b)}>
                        View
                      </Button>
                    )}
                    {manage && (
                      <Button small variant="secondary" aria-label={`Rename ${b.name}`} onClick={() => setRenaming(b)}>
                        Rename
                      </Button>
                    )}
                  </span>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {viewing?.latest && (
        <Modal title={viewing.name} onClose={() => setViewing(undefined)}>
          <PartView part={viewing.latest} />
        </Modal>
      )}
      {renaming && (
        <Modal title={`Rename ${renaming.name}`} onClose={() => setRenaming(undefined)}>
          <Form
            submit="Save name"
            onCancel={() => setRenaming(undefined)}
            onSubmit={async (form) => {
              const result = await api.PATCH('/v1/orgs/{orgId}/benchmarks/{benchmarkId}', {
                params: { path: { orgId, benchmarkId: renaming.id } },
                body: { name: text(form, 'name') ?? '' },
              });
              const message = failure(result, 'Could not rename the benchmark');
              if (message) return message;
              setRenaming(undefined);
              benchmarks.reload();
            }}
          >
            <Field label="Name" name="name" required maxLength={80} defaultValue={renaming.name} />
          </Form>
        </Modal>
      )}
    </>
  );
}
