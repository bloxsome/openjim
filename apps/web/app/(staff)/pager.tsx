import { Button } from '../ui';

/** Previous and Next under a list that is read `size` rows at a time. Shows nothing while the first page holds every row. */
export function Pager({ offset, rows, size, busy, onOffset }: { offset: number; rows: number; size: number; busy: boolean; onOffset: (offset: number) => void }) {
  if (offset === 0 && rows !== size) return null;
  return (
    <div className="mt-4 flex items-center justify-between gap-2">
      <Button variant="secondary" small disabled={offset === 0 || busy} onClick={() => onOffset(Math.max(0, offset - size))}>
        Previous
      </Button>
      <span className="text-sm text-muted">{rows > 0 ? `${offset + 1}–${offset + rows}` : ''}</span>
      <Button variant="secondary" small disabled={rows < size || busy} onClick={() => onOffset(offset + size)}>
        Next
      </Button>
    </div>
  );
}
