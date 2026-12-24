import type { Row, Section } from './report.js';

/** Decimal places of a currency, as in lib/format. */
function digitsOf(currency: string): number {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/** Minor units as a plain decimal, worked out on the digits. */
function majorUnits(minor: number, currency: string): string {
  const digits = digitsOf(currency);
  const text = String(Math.abs(minor)).padStart(digits + 1, '0');
  return `${minor < 0 ? '-' : ''}${digits ? `${text.slice(0, -digits)}.${text.slice(-digits)}` : text}`;
}

/**
 * A spreadsheet runs a cell that begins with one of these as a formula, also
 * in quotes and also after blanks. A name typed by a member must never do
 * that, so it gets an apostrophe in front, which makes the cell text.
 */
const FORMULA = /^[\s\p{Cc}\p{Cf}]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]|^[\t\r\n]/u;

const quoted = (text: string) => (/[",;\r\n\t']|^\s|\s$/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
export const textCell = (text: string): string => quoted(FORMULA.test(text) ? `'${text}` : text);

function cell(column: Section['columns'][number], row: Row): string {
  const value = row[column.key];
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return textCell(value);
  // Numbers are the server's own, so a minus sign in front is one.
  if (column.unit === 'money') return majorUnits(value, String(row.currency));
  if (column.unit === 'percent') return String(Number((value * 100).toFixed(2)));
  return String(Number(value.toFixed(2)));
}

/** One table as a CSV file: one row per row, percentages as numbers from 0 to 100, money in major units next to its currency. */
export function toCsv({ columns, rows }: Pick<Section, 'columns' | 'rows'>): string {
  const head = columns.map((c) => textCell(c.unit === 'percent' ? `${c.label} (%)` : c.label));
  const lines = [head, ...rows.map((row) => columns.map((c) => cell(c, row)))].map((cells) => cells.join(','));
  // The byte order mark tells Excel that names are in UTF-8.
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
