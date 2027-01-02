import { MemberInputSchema, SaveAccountSchema } from '../../contract/index.js';
import type { Config } from '../../config/index.js';
import { createApiKeyService } from '../../keys/index.js';
import { realClock, realIds } from '../../lifecycle/index.js';
import { createMemberService } from '../../sign-in/members.js';
import { createPostgresStore } from '../../store/index.js';
import { CommandError, runPersonCommand } from '../index.js';
import { printable, serviceAddress, withAdmin } from './database.js';

type Settings = Pick<Config, 'linkKey' | 'signIn'>;
interface Company { id: string; name: string; people: number }
const personUsage = 'Use: person list, person add EMAIL NAME sender|manager, person remove EMAIL or person new-device EMAIL. With more than one company also: --company NAME';
const same = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase();

const readCompanies = () => withAdmin(async client => (await client.query<Company>(`SELECT a.id,a.data->>'name' AS name,(SELECT count(*)::int FROM esign.members m WHERE m.account_id=a.id AND m.data->>'removedAt' IS NULL) AS people
  FROM esign.accounts a ORDER BY a.data->>'createdAt',a.id`)).rows);

async function using<T>(settings: Settings, work: (members: ReturnType<typeof createMemberService>, accounts: ReturnType<typeof createApiKeyService>) => Promise<T>): Promise<T> {
  return withAdmin(async client => {
    // The same lock as for products, so that a name cannot be used twice at the same moment.
    await client.query('SELECT pg_advisory_lock(824601,2)');
    const store = await createPostgresStore(serviceAddress());
    try { return await work(createMemberService({ store, clock: realClock, ids: realIds, linkKey: settings.linkKey }), createApiKeyService({ store, clock: realClock, ids: realIds })); }
    finally { await store.close(); }
  });
}

/** The company, its manager, and that people sign in here: the answers of an installation belong together. */
export function checkFirstPerson(company: string, email: string, name: string) {
  if (!SaveAccountSchema.safeParse({ name: company }).success) throw new CommandError('COMPANY must have 1 to 200 characters on one line');
  if (!MemberInputSchema.shape.email.safeParse(email).success) throw new CommandError('MANAGER_EMAIL must be an email address');
  if (!MemberInputSchema.shape.name.safeParse(name).success) throw new CommandError('MANAGER_NAME must have 1 to 200 characters on one line');
}

/**
 * A company whose people sign in here, with its first manager. With `again`, an installation that was cut off goes on: nobody has
 * seen the code from before, so the same person gets a new one.
 */
export async function makeCompany(settings: Settings, company: string, email: string, name: string, again: boolean, write: (line: string) => void) {
  checkFirstPerson(company, email, name);
  await using(settings, async (members, accounts) => {
    const found = (await readCompanies()).find(each => same(each.name, company));
    if (found && !again) throw new CommandError(`There is an account with this name already. To add somebody to it: person add ${email.trim()} "${printable(name)}" manager --company "${printable(found.name)}"`);
    const account = found?.id ?? (await accounts.createAccount(company)).id;
    const there = (await members.list(account)).some(person => same(person.email, email));
    await runPersonCommand(['person', ...(there ? ['new-device', account, email] : ['add', account, email, name, 'manager'])], members, settings.signIn, write);
  });
}

/** `person` without an account id, which nobody who installed with the script knows. */
export async function runServerPerson(settings: Settings, [action, ...rest]: string[], company: string | undefined, write: (line: string) => void) {
  const wanted: Record<string, number> = { list: 0, add: 3, remove: 1, 'new-device': 1 };
  if (action === undefined || !Object.hasOwn(wanted, action) || rest.length !== wanted[action]) throw new CommandError(personUsage);
  const all = await readCompanies(), used = all.filter(({ people }) => people > 0);
  const found = company === undefined ? used : all.filter(({ id, name }) => id === company || same(name, company));
  if (company !== undefined && found.length !== 1) throw new CommandError(found.length ? 'Several accounts have this name. Use the id, which starts with acc_' : 'There is no account with this name');
  if (action === 'list') {
    if (!found.length) write('Nobody can sign in here yet. Begin with: company NAME EMAIL "NAME OF ITS MANAGER"');
    for (const { id, name } of found) { write(`${printable(name)}  ${id}`); await using(settings, members => runPersonCommand(['person', 'list', id], members, true, line => write('  ' + line))); }
    if (!settings.signIn) write('Nobody can sign in yet, because SIGN_IN is not set to email.');
    return;
  }
  if (!found.length) throw new CommandError('Nobody can sign in here yet. Begin with: company NAME EMAIL "NAME OF ITS MANAGER"');
  if (found.length > 1) throw new CommandError(`Say which company, for example: --company "${printable(found[0]!.name)}". See: person list`);
  await using(settings, members => runPersonCommand(['person', action, found[0]!.id, ...rest], members, settings.signIn, write));
}

/** Nothing when people do not sign in here. */
export const describePeople = (signIn: boolean): Promise<string[]> => !signIn ? Promise.resolve([]) : withAdmin(async client => (await client.query<{ email: string; name: string; role: string; account: string }>(
  `SELECT m.data->>'email' AS email,m.data->>'name' AS name,m.data->>'role' AS role,a.data->>'name' AS account FROM esign.members m JOIN esign.accounts a ON a.account_id=m.account_id AND a.id=m.account_id
    WHERE m.data->>'removedAt' IS NULL ORDER BY 4,1`)).rows.map(row => printable(`  ${row.email}  ${row.name}, ${row.role} of ${row.account}`)));
