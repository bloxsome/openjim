/** All that differs between SQLite in a file and SQLite in a Durable Object. The rest of the server sees neither. */
export interface Engine {
  /** Run one statement. */
  run(sql: string, params: SqlValue[]): { columns: string[]; rows: unknown[][]; changes: number };
  /** Run a script of several statements. */
  script(sql: string): void;
  /** Keep what `work` writes if it succeeds, and nothing of it if it throws. Never called twice at once, but inside itself. */
  transaction<T>(work: () => Promise<T>): Promise<T>;
  close(): void;
}
export type SqlValue = string | number | null;
