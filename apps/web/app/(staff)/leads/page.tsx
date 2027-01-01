'use client';

import { useEffect, useState } from 'react';
import { api, failure, type Lead, type LeadSummary } from '@/lib/api';
import { text } from '@/lib/format';
import { useLoad, useNewest } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { LeadCard, stageLabels, type Stage } from '@/components/leads';
import { useStaffList } from '@/components/lead-owners';
import { Button, EmptyState, Field, Form, LoadError, Loading, Modal, Notice, PageHeader, Select, Tabs, Textarea } from '../../ui';
import { oneOf } from '../choice';

type Show = 'open' | 'due' | Stage;
const SHOWS: Show[] = ['open', 'due', 'new', 'contacted', 'trial_booked', 'won', 'lost'];
const COLUMNS = ['new', 'contacted', 'trial_booked'] as const;
const BOARD_LIMIT = 200;
const labels: Record<Show, string> = { ...stageLabels, open: 'Open', due: 'Follow-ups due' };

const empty: Record<Show, string> = {
  open: 'Leads come in through your enquiry form and sign-up page, or you add them here.',
  due: 'Nobody is waiting for you to get in touch today.',
  new: 'Everyone has been contacted.',
  contacted: 'Leads you have called or written to are listed here.',
  trial_booked: 'Leads with a free class booked are listed here.',
  won: 'Leads who became members are listed here.',
  lost: 'Leads you mark as lost are listed here.',
};

export default function LeadsPage() {
  const { orgId, can } = useStaff();
  const path = { orgId };
  const staff = useStaffList();
  const [show, setShowState] = useState<Show>('open');
  const [board, setBoard] = useState(false);
  const [source, setSource] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [adding, setAdding] = useState(false);

  // Kept in the address, so that the dashboard can link to one list and a reload stays on it.
  useEffect(() => {
    const wanted = oneOf(SHOWS, new URLSearchParams(window.location.search).get('show'));
    if (wanted) setShowState(wanted);
  }, []);
  const setShow = (next: Show) => {
    setShowState(next);
    window.history.replaceState(window.history.state, '', next === 'open' ? '/leads' : `/leads?show=${next}`);
  };

  const filter = { ...(source ? { source } : {}), ...(ownerId ? { ownerId } : {}) };
  const summary = useLoad<LeadSummary>(() => api.GET('/v1/orgs/{orgId}/leads/summary', { params: { path, query: filter } }), [orgId, source, ownerId]);
  const onBoard = board && show === 'open';
  const which = show === 'due' ? { due: 'true' as const } : show === 'open' ? {} : { stage: show };
  const list = useNewest<Lead>(
    (limit, offset) => api.GET('/v1/orgs/{orgId}/leads', { params: { path, query: { ...filter, ...which, limit, offset } } }),
    [orgId, source, ownerId, show],
  );
  const all = useLoad<Lead[]>(
    onBoard ? () => api.GET('/v1/orgs/{orgId}/leads', { params: { path, query: { ...filter, limit: BOARD_LIMIT } } }) : null,
    [orgId, source, ownerId, onBoard],
  );
  const shown = onBoard ? all : list;
  const reload = () => {
    summary.reload();
    shown.reload();
  };

  const counts = summary.data;
  const count = (id: Show) => (!counts ? '' : ` (${id === 'due' ? counts.due : id === 'open' ? COLUMNS.reduce((n, stage) => n + counts.stages[stage], 0) : counts.stages[id]})`);
  const today = counts?.today ?? '';

  return (
    <>
      <PageHeader title="Leads" subtitle="People who are interested and not members yet" actions={can('people.manage') && <Button onClick={() => setAdding(true)}>Add lead</Button>} />
      {show !== 'due' && !!counts && counts.due > 0 && (
        <div className="mb-5">
          <Notice tone="warning">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <p>
                <span className="font-semibold">{counts.due === 1 ? '1 lead is' : `${counts.due} leads are`} waiting for a follow-up</span> that was planned for today or
                earlier.
              </p>
              <Button small variant="secondary" onClick={() => setShow('due')}>
                Show {counts.due === 1 ? 'it' : 'them'}
              </Button>
            </div>
          </Notice>
        </div>
      )}
      <Tabs tabs={SHOWS.map((id) => ({ id, label: labels[id] + count(id) }))} value={show} onChange={setShow} label="Which leads" />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Select label="Source" value={source} onChange={(event) => setSource(event.target.value)}>
          <option value="">All sources</option>
          {(counts?.sources ?? []).map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
        <Select label="Owner" value={ownerId} onChange={(event) => setOwnerId(event.target.value)}>
          <option value="">Everyone</option>
          <option value="none">Nobody</option>
          {staff.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
        {show === 'open' && (
          <Button variant="secondary" onClick={() => setBoard(!board)}>
            {board ? 'Show as list' : 'Show as board'}
          </Button>
        )}
      </div>

      <LoadError error={shown.error ?? summary.error} onRetry={reload} />
      {!shown.data && !shown.error && <Loading />}
      {!onBoard && <List list={list} show={show} filtered={!!(source || ownerId)} today={today} onChanged={reload} />}
      {onBoard && all.data && <Board leads={all.data} today={today} count={count} onChanged={reload} />}

      {adding && (
        <AddLeadDialog
          sources={counts?.sources ?? []}
          onClose={() => setAdding(false)}
          onAdded={() => {
            setAdding(false);
            reload();
          }}
        />
      )}
    </>
  );
}

function List({ list, show, filtered, today, onChanged }: { list: ReturnType<typeof useNewest<Lead>>; show: Show; filtered: boolean; today: string; onChanged: () => void }) {
  return (
    <>
      {list.data?.length === 0 && <EmptyState title={filtered ? 'No leads match' : show === 'due' ? 'No follow-ups due' : 'No leads here'}>{!filtered && empty[show]}</EmptyState>}
      {list.rows.length > 0 && (
        <ul aria-label={labels[show]} className="space-y-3">
          {list.rows.map((lead) => (
            <li key={lead.id}>
              <LeadCard lead={lead} today={today} onChanged={onChanged} />
            </li>
          ))}
        </ul>
      )}
      {list.more && (
        <div className="mt-4">
          <Button variant="secondary" onClick={list.loadMore}>
            Load more
          </Button>
        </div>
      )}
    </>
  );
}

/** The open leads as one column for each stage they pass through. */
function Board({ leads, today, count, onChanged }: { leads: Lead[]; today: string; count: (stage: Stage) => string; onChanged: () => void }) {
  return (
    <>
      {leads.length === BOARD_LIMIT && <p className="mb-3 text-sm text-muted">The board shows the newest {BOARD_LIMIT} leads. The list has all of them.</p>}
      <div className="grid items-start gap-4 lg:grid-cols-3">
        {COLUMNS.map((stage) => {
          const inStage = leads.filter((lead) => lead.stage === stage);
          return (
            <section key={stage} aria-label={stageLabels[stage]} className="space-y-3 rounded-xl bg-sunken p-3">
              <h2 className="font-display px-1 text-base">
                {stageLabels[stage]}
                {count(stage)}
              </h2>
              {inStage.length === 0 && <p className="text-sm text-muted">Nobody</p>}
              {inStage.map((lead) => (
                <LeadCard key={lead.id} lead={lead} today={today} onChanged={onChanged} showStage={false} />
              ))}
            </section>
          );
        })}
      </div>
    </>
  );
}

function AddLeadDialog({ sources, onClose, onAdded }: { sources: string[]; onClose: () => void; onAdded: () => void }) {
  const { orgId } = useStaff();
  return (
    <Modal title="Add lead" onClose={onClose}>
      <Form
        submit="Add lead"
        busy="Adding…"
        onCancel={onClose}
        onSubmit={async (form) => {
          const optional = { email: text(form, 'email'), phone: text(form, 'phone'), leadSource: text(form, 'leadSource'), notes: text(form, 'notes') };
          const result = await api.POST('/v1/orgs/{orgId}/people', {
            params: { path: { orgId } },
            body: { firstName: text(form, 'firstName') ?? '', lastName: text(form, 'lastName') ?? '', status: 'lead', ...optional },
          });
          const message = failure(result, 'Could not add the lead');
          if (message) return message;
          onAdded();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="First name" name="firstName" required maxLength={80} autoComplete="off" />
          <Field label="Last name" name="lastName" required maxLength={80} autoComplete="off" />
          <Field label="Email (optional)" name="email" type="email" maxLength={254} autoComplete="off" />
          <Field label="Phone (optional)" name="phone" type="tel" maxLength={40} autoComplete="off" />
        </div>
        <Field label="Source (optional)" name="leadSource" maxLength={60} list="lead-sources" autoComplete="off" hint="How they found you, e.g. Walk-in" />
        <datalist id="lead-sources">
          {[...new Set(['Walk-in', 'Phone call', 'Friend', ...sources])].map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        <Textarea label="Notes (optional)" name="notes" rows={3} maxLength={5000} />
      </Form>
    </Modal>
  );
}
