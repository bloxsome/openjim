/**
 * Spreadsheet export. A spreadsheet runs a cell that begins with one of these
 * as a formula, and names and notes come from people, so text like that gets a
 * leading apostrophe. Numbers are ours and stay numbers, minus sign included.
 */
const FORMULA = /^\s*[=+\-@\t\r\n＝＋－＠]/;

function cell(value: string | number | null): string {
  if (value === null) return '';
  if (typeof value === 'number') return String(value);
  const safe = FORMULA.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** A CSV file that Excel, too, reads as UTF-8. */
export const toCsv = (rows: Array<Array<string | number | null>>): string => `\ufeff${rows.map((r) => `${r.map(cell).join(',')}\r\n`).join('')}`;
