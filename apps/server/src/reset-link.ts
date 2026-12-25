import { loadConfig } from './config.js';
import { createDatabase } from './db/client.js';
import { passwordResetLink } from './modules/accounts.service.js';

/** For whoever runs the server: print a password reset link for an account, to pass on when email cannot carry it. */
const email = process.argv[2];
if (!email) throw new Error('Give the email address of the account');
const config = loadConfig();
const db = createDatabase(config.databaseUrl);
try {
  const url = await passwordResetLink({ db, config }, email);
  if (!url) throw new Error(`No account has the address ${email}`);
  console.log(`${url}\nIt works once, for one hour. Give it to nobody but the holder of the account.`);
} finally {
  await db.close();
}
