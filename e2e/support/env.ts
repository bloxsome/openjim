/** Where the servers under test listen. Change them to run several checkouts side by side. */
const port = (name: string, fallback: number) => Number(process.env[name] || fallback);

export const API_PORT = port('E2E_API_PORT', 4100);
export const WEB_PORT = port('E2E_WEB_PORT', 3100);
export const MOBILE_PORT = port('E2E_MOBILE_PORT', 8100);
/** Where the made-up Square takes orders from tests; its own API is only reached from inside the server. */
export const SQUARE_PORT = port('E2E_SQUARE_PORT', 4101);

export const API = `http://localhost:${API_PORT}`;
export const WEB = `http://localhost:${WEB_PORT}`;
export const MOBILE = `http://localhost:${MOBILE_PORT}`;

/** A database of its own: another server on the same one would take this one's jobs and messages. */
export const DATABASE_URL = process.env.E2E_DATABASE_URL || 'postgres://openjim:openjim-dev-password@localhost:5432/openjim_e2e';
