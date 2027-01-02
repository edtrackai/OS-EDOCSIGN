import { createInterface } from 'node:readline/promises';
import pg from 'pg';
import { createAccountService } from '../accounts/index.js';
import { CloseAccountSchema, EsignError, idSchema, LIMITS } from '../contract/index.js';
import type { AccountStanding, Clock } from '../contract/index.js';
import type { OperatorStore } from '../store/index.js';
import { CommandError } from './index.js';
import { printable } from './server/database.js';

export const ACCOUNT_COMMANDS = ['account', 'close-account', 'reopen-account', 'erase-account', 'closed-accounts'] as const;
const usage = `Usage: node dist/cli/index.js account ACCOUNT_ID | close-account ACCOUNT_ID finish|cancel | reopen-account ACCOUNT_ID | erase-account ACCOUNT_ID [DAYS] [--end-file-links] | erase-account ACCOUNT_ID --again | closed-accounts`;
const day = (instant: string | null) => instant ? instant.slice(0, 16).replace('T', ' ') + ' UTC' : '-';

/** What is there, and what an erase would take away. */
export function describeAccount(account: AccountStanding): string[] {
  if (account.status === 'erased') return [`${account.id}: erased ${day(account.erasedAt)}, closed ${day(account.closedAt)}. ${account.documents} documents had been sent.`];
  return [`${printable(account.name)}  ${account.id}  ${account.status}${account.closedAt ? ' since ' + day(account.closedAt) : ''}`,
    `  Documents that were sent: ${account.documents}. Finished: ${account.finished}. Still out for signing: ${account.open}. The last one was sent: ${day(account.lastSentAt)}.`,
    `  Signers were promised that they can download finished documents until: ${day(account.fileLinksUntil)}.`,
    ...(account.eraseAt ? [`  It will be erased: ${day(account.eraseAt)}.`] : [])];
}

/** The operator's way to close, open and erase an account. The service can go on working. */
export async function runAccountCommand(args: string[], { store, adminUrl, clock, eraseAfterDays, write = console.log, ask = askOnTerminal, pause = 2000 }: {
  store: OperatorStore; adminUrl: string; clock: Clock; eraseAfterDays: number; write?: (line: string) => void; ask?: (question: string) => Promise<string>; pause?: number;
}) {
  const [command, id = '', ...rest] = args, show = (account: AccountStanding) => describeAccount(account).forEach(line => write(line));
  if (command === 'closed-accounts') {
    if (args.length !== 1) throw new CommandError(usage);
    for (const line of await closedAccounts(adminUrl)) write(line);
    return;
  }
  if (!idSchema('account').safeParse(id).success) throw new CommandError(usage);
  // The service itself stops what runs, within seconds. Here it is only made sure that nothing is opened again before that.
  const accounts = createAccountService({ store, clock, eraseAfterDays, logger: { info() {}, warn() {}, error() {} }, signing: { async cancelForClosure() {} }, batches: { async stopAccount(account) {
    if ((await store.forAccount(account, tx => tx.listRunning())).length) throw new CommandError('A table is still being sent. The service stops it now. Please repeat this command in a minute.');
  } } }).forOperator;
  try {
    if (command === 'account' && !rest.length) return show(await accounts.find(id));
    if (command === 'reopen-account' && !rest.length) {
      const { cancelled } = await accounts.reopen(id);
      write(`The account is open. ${cancelled ? `Documents that were cancelled before that: ${cancelled}. They stay so.` : 'Nothing was cancelled.'}`);
      return;
    }
    if (command === 'close-account' && rest.length === 1) {
      const input = CloseAccountSchema.safeParse({ requests: rest[0] });
      if (!input.success) throw new CommandError(usage);
      show(await accounts.close(id, input.data));
      return;
    }
    if (command !== 'erase-account') throw new CommandError(usage);
    // For an account that was erased before and came back with a backup. Everybody was told long ago, so it does not wait for anything and tells nobody.
    const again = rest.length === 1 && rest[0] === '--again';
    if (again) rest[0] = '0';
    const endFileLinks = again || rest.at(-1) === '--end-file-links';
    if (endFileLinks && !again) rest.pop();
    if (rest.length > 1 || (rest[0] !== undefined && (!/^\d{1,3}$/.test(rest[0]) || Number(rest[0]) > LIMITS.eraseDaysMax))) throw new CommandError(usage);
    const days = rest[0] === undefined ? eraseAfterDays : Number(rest[0]);
    const before = await accounts.find(id);
    show(before);
    if (before.status === 'erased') return;
    if (again) {
      let said = false;
      await onlyWhileHeld(adminUrl, id, { async wait() {
        if (!said) write('Making sure that nothing is sent. This takes half a minute.');
        said = true;
        await new Promise(resolve => setTimeout(resolve, pause));
      } });
    }
    if (before.status === 'open' && !again) throw new CommandError('Close the account first: close-account');
    write('All of it will be erased for good: documents, certificates, evidence, templates, people and keys. A backup that was made before still has it.');
    if (again) write('Nobody will be told, also not people who still have something to sign. Use --again only for an account that was erased before a backup was restored.');
    const count = async () => again || days > 0 ? 0 : await store.forAccount(id, tx => tx.countNotices()), notices = await count();
    if (notices) write(`${notices} ${notices === 1 ? 'email' : 'emails'} about the end of a document did not go out yet, for example that it was cancelled. Nobody gets them after the erase. To wait for them, stop here and repeat this command in a few minutes.`);
    const name = (await ask('Type the name of the account to confirm: ')).trim();
    if (name !== before.name) throw new CommandError('This is not the name of the account. Nothing will be erased.');
    if (await count() > notices) throw new CommandError('More emails about the end of a document are waiting now. Nothing was erased. Please repeat this command.');
    if (again) { await onlyWhileHeld(adminUrl, id); await accounts.close(id, { requests: 'finish' }); await onlyWhileHeld(adminUrl, id, { shut: true }); }
    const planned = await accounts.erase(id, { name, days, endFileLinks });
    if (Date.parse(planned.eraseAt!) > Date.now()) {
      write(`It will be erased ${day(planned.eraseAt)}. Until then reopen-account takes it back.`);
      if (!endFileLinks && planned.fileLinksUntil && planned.eraseAt! >= planned.fileLinksUntil && days < LIMITS.filesLinkDays) write('Not before the links end that signers were promised. With --end-file-links it does not wait for them.');
      return;
    }
    // At once, also while a restored service is held and does nothing by itself.
    let waiting = false;
    while (true) {
      while (await store.system.eraseStep(id)) waiting = false;
      const now = await accounts.find(id);
      if (now.status === 'erased') break;
      // Somebody opened it again, or a document went out for signing at the last moment.
      if (now.status !== 'erasing' && now.eraseAt === null) throw new CommandError('The erase was called back. Nothing was erased.');
      if (!waiting) write('Something is being sent at this moment. Waiting for its end, which can take up to ten minutes. If you stop here, the service goes on by itself.');
      waiting = true;
      await new Promise(resolve => setTimeout(resolve, pause));
    }
    write('The account was erased.');
  } catch (error) {
    if (error instanceof EsignError && error.issues) throw new CommandError(error.issues.map(issue => issue.message).join('\n'));
    if (error instanceof EsignError && error.code === 'not_found') throw new CommandError('There is no account with this ID');
    throw error;
  }
}

async function askOnTerminal(question: string) {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try { return await prompt.question(question); } finally { prompt.close(); }
}

/** Nothing erases an account that is open and at work with one command. With `shut` it marks the account as `keepShut` does it in a database that comes back beside the one that knows of the erase. */
async function onlyWhileHeld(connectionString: string, id: string, { shut = false, wait }: { shut?: boolean; wait?: () => Promise<unknown> } = {}) {
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    // Another instance that sends takes the mark back within ten seconds, so a mark that is older is true.
    const sure = "SELECT held_since<clock_timestamp()-interval '30 seconds' AS sure FROM esign.schema_version WHERE held_since IS NOT NULL";
    while (wait && (await client.query(sure)).rows[0]?.sure === false) await wait();
    const { rowCount } = await client.query(shut ? `UPDATE esign.closures SET settled=true,held='erased' WHERE account_id=$1 AND erased_at IS NULL AND (SELECT sure FROM (${sure}) s)` : `SELECT 1 FROM (${sure}) s WHERE sure`, shut ? [id] : []);
    if (!rowCount) throw new CommandError(`--again works only after a restore, until send-waiting. Now emails and webhooks go out. Instead, use close-account ${id} cancel, which also tells the people who still have something to sign, and then erase-account ${id} 0 --end-file-links.`);
  }
  finally { await client.end(); }
}

/** With the administrative role, because it looks at every account. */
async function closedAccounts(connectionString: string): Promise<string[]> {
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    const { rows } = await client.query(`SELECT c.account_id AS id,a.data->>'name' AS name,c.* FROM esign.closures c LEFT JOIN esign.accounts a ON a.account_id=c.account_id ORDER BY c.closed_at`);
    if (!rows.length) return ['No account is closed.'];
    const at = (value: Date | null) => day(value && value.toISOString());
    return rows.map(row => [row.id, row.erased_at ? 'erased ' + at(row.erased_at) : row.held === 'erased' ? 'ERASED BEFORE THE RESTORE, BACK NOW' : row.erase_started ? 'being erased' : row.erase_at ? 'will be erased ' + at(row.erase_at) : 'closed',
      `closed ${at(row.closed_at)} by ${row.closed_by}`, ...(row.erase_asked_by ? [`erase asked by ${row.erase_asked_by}`] : []), ...(row.erased_at ? [`${row.documents} documents`] : [printable(row.name)])].join('  '));
  } finally { await client.end(); }
}
