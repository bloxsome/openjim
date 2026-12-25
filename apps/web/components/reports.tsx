'use client';

import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { formatRange, formatValue, changeOf, NO_CHANGE, type Bucket, type Column, type Row, type Section, type Tile } from '@/lib/report';
import { api, failure } from '@/lib/api';
import { useLoad } from '@/lib/hooks';
import { Button, Card, Form, LoadError, Loading, Modal, Select, Table, Td, Th } from '@/app/ui';
import { isOneOf } from './options';
import { TimeChart } from './time-chart';

const TONES = { good: 'text-success', bad: 'text-danger', neutral: 'text-muted' };

/** One figure, how it moved since the period before, and what it means. */
export function FigureTile({ tile, href, explain = true }: { tile: Tile; href?: string; explain?: boolean }) {
  const change = changeOf(tile);
  return (
    <div className="min-w-0 rounded-xl border border-border bg-surface p-4">
      <dt className="text-sm text-muted">
        {href ? (
          <Link href={href} className="underline decoration-border underline-offset-2 hover:text-text">
            {tile.label}
          </Link>
        ) : (
          tile.label
        )}
      </dt>
      <dd className="font-display tabular-nums mt-1 text-[1.75rem] leading-tight break-words">{formatValue(tile.value, tile.unit, tile.currency)}</dd>
      {change && (
        <dd className="mt-1 text-xs text-muted">
          <span className={`tabular-nums font-semibold ${TONES[change.tone]}`}>{change.text}</span>
          {change.text !== NO_CHANGE && <> from {formatValue(tile.previous, tile.unit, tile.currency)}</>}
        </dd>
      )}
      {explain && <dd className="mt-2 max-w-prose text-xs text-muted">{tile.definition}</dd>}
    </div>
  );
}

/** What figures mean, once each. */
export function Definitions({ columns }: { columns: Array<Pick<Column, 'key' | 'label' | 'definition'>> }) {
  const defined = columns.filter((c, i) => c.definition && columns.findIndex((o) => o.definition === c.definition) === i);
  if (defined.length === 0) return null;
  return (
    <details className="group text-sm">
      <summary className="flex w-fit min-h-6 cursor-pointer list-none items-center gap-1 rounded-sm text-muted hover:text-text coarse:min-h-11 [&::-webkit-details-marker]:hidden">
<ChevronRight aria-hidden size={16} strokeWidth={1.75} className="shrink-0 transition-transform group-open:rotate-90" />
What the figures mean</summary>
      <dl className="mt-2 max-w-prose space-y-2">
        {defined.map((c) => (
          <div key={c.key}>
            <dt className="font-medium">{c.label}</dt>
            <dd className="text-muted">{c.definition}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

const ROWS_AT_FIRST = 15;
const isNumber = (c: Column) => c.unit !== 'text' && c.unit !== 'date';

function ReportTable({ section, bar, currency }: { section: Section; bar?: string; currency: string | null }) {
  const [all, setAll] = useState(false);
  const { columns, rows } = section;
  const longest = bar ? Math.max(...rows.map((r) => Math.abs(Number(r[bar] ?? 0)))) : 0;
  const digits = bar ? Math.max(...rows.map((r) => formatValue(r[bar], columns.find((c) => c.key === bar)!.unit, currency).length)) : 0;
  const cell = (c: Column, row: Row) => {
    const text = formatValue(row[c.key], c.unit, currency);
    if (c.key === 'name' && row.personId) {
      return (
        <Link href={`/people/${row.personId}`} className="font-medium text-brand-ink underline">
          {text}
        </Link>
      );
    }
    if (c.key !== bar) return text;
    const value = Number(row[c.key] ?? 0);
    return (
      <span className="inline-flex items-center gap-2 align-middle">
        <span className="shrink-0 text-right tabular-nums" style={{ width: `${digits + 1}ch` }}>
          {text}
        </span>
        <span aria-hidden className="h-3 w-20 sm:w-32">
          <span className={`block h-full rounded-r ${value < 0 ? 'bg-danger' : 'bg-brand'}`} style={{ width: `${longest ? (Math.abs(value) / longest) * 100 : 0}%` }} />
        </span>
      </span>
    );
  };
  return (
    <div className="space-y-3">
      <Table
        caption={section.title}
        head={columns.map((c) => (
          <Th key={c.key} className={isNumber(c) && c.key !== bar ? 'text-right' : ''}>
            {c.label}
          </Th>
        ))}
      >
        {(all ? rows : rows.slice(0, ROWS_AT_FIRST)).map((row, i) => (
          <tr key={i}>
            {columns.map((c) => (
              <Td key={c.key} className={isNumber(c) && c.key !== bar ? 'tabular-nums sm:text-right' : ''}>
                {cell(c, row)}
              </Td>
            ))}
          </tr>
        ))}
      </Table>
      {rows.length > ROWS_AT_FIRST && (
        <Button small variant="secondary" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${rows.length}`}
        </Button>
      )}
    </div>
  );
}

/** A table whose cells are shaded by size: the darkest is the highest value of its unit. */
function ShadedGrid({ section, currency }: { section: Section; currency: string | null }) {
  const { columns, rows, title } = section;
  // Only the columns that are alike are shaded; a total next to them is not.
  const unit = columns.at(-1)!.unit;
  const shaded = columns.filter((c) => c.unit === unit);
  const most = Math.max(...rows.flatMap((r) => shaded.map((c) => Number(r[c.key] ?? 0))));
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the table scrolls sideways, which the keyboard must be able to do
    <div className="overflow-x-auto" tabIndex={0} role="group" aria-label={title}>
      <table className="w-full border-separate border-spacing-0.5 text-center text-xs tabular-nums">
        <caption className="sr-only">{title}</caption>
        <thead>
          <tr className="text-muted">
            {columns.map((c, i) => (
              <th key={c.key} scope="col" className={`px-1.5 py-1 font-medium ${i === 0 ? 'sticky left-0 bg-surface text-left' : ''}`}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {columns.map((c, n) => {
                const value = row[c.key];
                if (n === 0) {
                  return (
                    <th key={c.key} scope="row" className="sticky left-0 bg-surface px-1.5 py-1.5 text-left font-medium whitespace-nowrap">
                      {value}
                    </th>
                  );
                }
                const share = shaded.includes(c) && typeof value === 'number' && most > 0 ? value / most : 0;
                return (
                  <td key={c.key} className="min-w-11 rounded-sm px-1.5 py-1.5" style={share > 0 ? { background: `color-mix(in srgb, var(--color-brand-ink) ${Math.round(4 + share * 46)}%, var(--color-surface))` } : undefined}>
                    {value === null || value === undefined ? '' : formatValue(value, c.unit, currency)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One table of a report, drawn the way the API says, with its definitions and its CSV file. */
export function ReportSection({ section, bucket, currency, csv }: { section: Section; bucket: Bucket; currency: string | null; csv: string }) {
  const { chart } = section;
  const overTime = chart && (chart.type === 'line' || chart.type === 'columns' || chart.type === 'stacked');
  const headings = section.columns.map((c) => (c.key === 'date' && overTime ? { ...c, label: { day: 'Day', week: 'Week from', month: 'Month from' }[bucket] } : c));
  const table = { ...section, columns: headings };
  return (
    <Card
      title={section.title}
      actions={
        section.rows.length > 0 && (
          <a href={csv} download className="inline-flex min-h-6 items-center text-sm font-medium text-brand-ink underline coarse:min-h-11" aria-label={`Download CSV: ${section.title}`}>
            Download CSV
          </a>
        )
      }
    >
      <div className="space-y-4">
        {section.note && <p className="text-sm text-muted">{section.note}</p>}
        {section.rows.length === 0 ? (
          <p className="text-sm text-muted">Nothing to show.</p>
        ) : overTime ? (
          <>
            <TimeChart title={section.title} chart={chart} columns={section.columns} rows={section.rows} bucket={bucket} currency={currency} />
            <details className="group text-sm">
              <summary className="flex w-fit min-h-6 cursor-pointer list-none items-center gap-1 rounded-sm text-muted hover:text-text coarse:min-h-11 [&::-webkit-details-marker]:hidden">
<ChevronRight aria-hidden size={16} strokeWidth={1.75} className="shrink-0 transition-transform group-open:rotate-90" />
Show as a table</summary>
              <div className="mt-2">
                <ReportTable section={table} currency={currency} />
              </div>
            </details>
          </>
        ) : chart?.type === 'grid' ? (
          <ShadedGrid section={section} currency={currency} />
        ) : (
          <ReportTable section={table} {...(chart ? { bar: chart.y[0] } : {})} currency={currency} />
        )}
        <Definitions columns={section.columns} />
      </div>
    </Card>
  );
}

/** Which days are shown and what they are compared with. */
export function PeriodNote({ frame }: { frame: { range: { from: string; to: string }; previous: { from: string; to: string }; partial: boolean; timezone: string } }) {
  return (
    <p className="text-sm text-muted">
      {formatRange(frame.range)}
      {frame.partial && ', today so far included'}. Compared with {formatRange(frame.previous)}. Days are those of {frame.timezone.replaceAll('_', ' ')}.
    </p>
  );
}

/** Choose to get the main figures by email. Everyone chooses for themselves. */
export function SummaryEmailButton({ orgId, email }: { orgId: string; email: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button small variant="secondary" onClick={() => setOpen(true)}>
        Get by email
      </Button>
      {open && <SummaryEmailDialog orgId={orgId} email={email} onClose={() => setOpen(false)} />}
    </>
  );
}

function SummaryEmailDialog({ orgId, email, onClose }: { orgId: string; email: string; onClose: () => void }) {
  const path = { orgId };
  const current = useLoad(() => api.GET('/v1/orgs/{orgId}/report-summary', { params: { path } }), [orgId]);
  return (
    <Modal title="Main figures by email" onClose={onClose}>
      <LoadError error={current.error} onRetry={current.reload} />
      {!current.data && !current.error && <Loading />}
      {current.data && (
        <Form
          submit="Save"
          onCancel={onClose}
          onSubmit={async (form) => {
            const chosen = String(form.get('frequency'));
            const frequency = isOneOf(['weekly', 'monthly'], chosen) ? chosen : null;
            const message = failure(await api.PUT('/v1/orgs/{orgId}/report-summary', { params: { path }, body: { frequency } }), 'Could not save this');
            if (message) return message;
            onClose();
          }}
        >
          <Select label="How often" name="frequency" defaultValue={current.data.frequency ?? ''} hint={`Sent to ${email} in the morning after the week or month, with the figures your role may see.`}>
            <option value="">Never</option>
            <option value="weekly">Every week, on Monday</option>
            <option value="monthly">Every month, on the 1st</option>
          </Select>
        </Form>
      )}
    </Modal>
  );
}

