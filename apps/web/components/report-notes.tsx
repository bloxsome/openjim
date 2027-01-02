import { ChevronRight } from 'lucide-react';
import { formatRange, type Column } from '@/lib/report';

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

/** Which days are shown and what they are compared with. */
export function PeriodNote({ frame }: { frame: { range: { from: string; to: string }; previous: { from: string; to: string }; partial: boolean; timezone: string } }) {
  return (
    <p className="text-sm text-muted">
      {formatRange(frame.range)}
      {frame.partial && ', today so far included'}. Compared with {formatRange(frame.previous)}. Days are those of {frame.timezone.replaceAll('_', ' ')}.
    </p>
  );
}
