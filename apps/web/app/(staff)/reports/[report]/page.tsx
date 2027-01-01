'use client';

import { REPORT_KEYS, REPORT_PERIODS, REPORTS, type ReportKey } from '@openjim/contracts/reports';
import { notFound, useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { EmptyState, Field, LoadError, Loading, PageHeader, Select } from '@/app/ui';
import { FigureTile, ReportSection, SummaryEmailButton } from '@/components/reports';
import { PeriodNote } from '@/components/report-notes';
import { api, type Location, type Report } from '@/lib/api';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';

export default function ReportPage() {
  const { report } = useParams<{ report: string }>();
  const { can } = useStaff();
  const key = REPORT_KEYS.find((k) => k === report);
  if (!key) notFound();
  if (!can(REPORTS[key].permission)) return <EmptyState title="Your role does not let you see this report">Someone who manages roles can change that in Settings.</EmptyState>;
  return <ReportView key={key} report={key} />;
}

const DEFAULT_PERIOD = 'last_30_days';

function ReportView({ report: key }: { report: ReportKey }) {
  const { org, orgId, me } = useStaff();
  const { title, byLocation } = REPORTS[key];
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const asked = (name: string) => search.get(name) ?? undefined;
  const [from, to] = [asked('from'), asked('to')];
  const period = asked('period') ?? DEFAULT_PERIOD;
  const query = { ...(from && to ? { from, to } : { period }), bucket: asked('bucket'), ...(byLocation ? { locationId: asked('locationId') } : {}) };

  /** The filters live in the address, so that a view can be reloaded, sent to someone, and kept in the browser's history. */
  function change(next: Record<string, string | undefined>) {
    const params = new URLSearchParams(search);
    for (const [name, value] of Object.entries(next)) {
      if (value) params.set(name, value);
      else params.delete(name);
    }
    router.push(`${pathname}?${params}`, { scroll: false });
  }

  const path = { orgId };
  // The address can hold anything; the API says what is wrong with it.
  const loaded = useLoad<Report>(
    () => api.GET('/v1/orgs/{orgId}/reports/{report}', { params: { path: { ...path, report: key }, query: query as Report['range'] } }),
    [orgId, key, JSON.stringify(query)],
  );
  const locations = useLoad<Location[]>(byLocation ? () => api.GET('/v1/orgs/{orgId}/locations', { params: { path } }) : null, [orgId, byLocation]);
  const report = loaded.data;

  const currencies = [...new Set([...(report?.tiles ?? []).map((t) => t.currency), ...(report?.sections ?? []).flatMap((s) => s.rows.map((r) => r.currency))])]
    .filter((c): c is string => typeof c === 'string')
    .sort();
  // Amounts in different currencies cannot be added up, so the page shows one at a time.
  const wanted = asked('currency') ?? org.defaultCurrency;
  const currency = currencies.includes(wanted) ? wanted : (currencies[0] ?? null);

  const csv = (section: string) =>
    `/v1/orgs/${orgId}/reports/${key}/csv?${new URLSearchParams(Object.entries({ ...query, section }).filter((e): e is [string, string] => e[1] !== undefined))}`;

  return (
    <>
      <PageHeader title={title} actions={<SummaryEmailButton orgId={orgId} email={me.user.email} />} />
      <div className="space-y-6">
        <Filters asked={asked} change={change} report={report} locations={byLocation ? locations.data : undefined} currencies={currencies} currency={currency} />

        <LoadError error={loaded.error} onRetry={loaded.reload} />
        {!report && !loaded.error && <Loading />}
        {report && <Figures report={report} currency={currency} busy={loaded.loading} csv={csv} />}
      </div>
    </>
  );
}

/** The tiles and sections of a report, with the amounts in `currency` and whatever has no currency. */
function Figures({ report, currency, busy, csv }: { report: Report; currency: string | null; busy: boolean; csv: (section: string) => string }) {
  const own = (value: unknown) => value === null || value === undefined || value === currency;
  return (
    <div className={`space-y-6 transition-opacity ${busy ? 'opacity-50' : ''}`} aria-busy={busy}>
      <PeriodNote frame={report} />
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {report.tiles
          .filter((t) => own(t.currency))
          .map((tile) => (
            <FigureTile key={tile.metric} tile={tile} />
          ))}
      </dl>
      {report.sections.map((section) => {
        const shown = {
          ...section,
          columns: section.columns.filter((c) => c.key !== 'currency'),
          rows: section.rows.filter((r) => own(r.currency)),
        };
        return <ReportSection key={section.key} section={shown} bucket={report.bucket} currency={currency} csv={csv(section.key)} />;
      })}
    </div>
  );
}

/** What the report is about: the period, how it is grouped, and one location or currency where there are several. */
function Filters({
  asked,
  change,
  report,
  locations,
  currencies,
  currency,
}: {
  asked: (name: string) => string | undefined;
  change: (next: Record<string, string | undefined>) => void;
  report: Report | undefined;
  locations: Location[] | undefined;
  currencies: string[];
  currency: string | null;
}) {
  const [from, to] = [asked('from'), asked('to')];
  const period = asked('period') ?? DEFAULT_PERIOD;
  return (
    <div role="group" aria-label="What to show" className="grid grid-cols-2 gap-3 md:grid-cols-4">
      <Select
        label="Period"
        value={from && to ? 'custom' : period}
        onChange={(e) =>
          e.target.value === 'custom'
            ? change({ period: undefined, bucket: undefined, ...report?.range })
            : change({ period: e.target.value, from: undefined, to: undefined, bucket: undefined })
        }
      >
        {Object.entries(REPORT_PERIODS).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
        <option value="custom">Other dates</option>
      </Select>
      {from && to && (
        <>
          <Field key={`from ${from}`} label="From" type="date" defaultValue={from} max={to} onBlur={(e) => e.target.value && e.target.value !== from && change({ from: e.target.value })} />
          <Field key={`to ${to}`} label="To" type="date" defaultValue={to} min={from} onBlur={(e) => e.target.value && e.target.value !== to && change({ to: e.target.value })} />
        </>
      )}
      <Select label="Group by" value={asked('bucket') ?? report?.bucket ?? ''} onChange={(e) => change({ bucket: e.target.value })}>
        <option value="day">Day</option>
        <option value="week">Week</option>
        <option value="month">Month</option>
      </Select>
      {locations && locations.length > 1 && (
        <Select label="Location" value={asked('locationId') ?? ''} onChange={(e) => change({ locationId: e.target.value })}>
          <option value="">All locations</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </Select>
      )}
      {currencies.length > 1 && (
        <Select label="Currency" value={currency!} onChange={(e) => change({ currency: e.target.value })}>
          {currencies.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </Select>
      )}
    </div>
  );
}
