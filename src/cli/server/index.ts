import { once } from 'node:events';
import { connect } from 'node:tls';
import { describeError } from '../../config/logger.js';
import { SCHEMA_VERSION } from '../../store/index.js';
import { CommandError } from '../index.js';
import { decryptBackup, encryptBackup, readPassword } from './backup-file.js';
import { checkDatabase } from './check.js';
import { checkName, compareDatabases, deleteDatabase, endSignIns, describeDatabase, describeSorting, listDatabases, parseDescription, migrateDatabase, prepareDatabase, printable, schemaVersion, swapDatabase, waiting, withAdmin } from './database.js';
import { checkMail } from './mail.js';
import { describePeople, makeCompany, runServerPerson } from './people.js';
import { describeProducts, endKey, makeKey, makeProduct } from './products.js';
import { allowFrame, checkChange, checkService, formatFiles, newSettings, onlyKnown, parseValues, restoredSettings, type Values } from './settings.js';

/** What `server/osedocsign.sh` calls. Secrets come in through the input and the environment, never as an argument. */
type Command = (args: string[]) => Promise<void>;

async function readInput(limit = 1024 * 1024): Promise<string> {
  const pieces: Buffer[] = [];
  let size = 0;
  for await (const piece of process.stdin as AsyncIterable<Buffer>) {
    size += piece.length;
    if (size > limit) throw new CommandError('The input is too large');
    pieces.push(piece);
  }
  return Buffer.concat(pieces).toString('utf8');
}

async function writeAll(pieces: AsyncIterable<Buffer>) {
  for await (const piece of pieces) if (piece.length && !process.stdout.write(piece)) await once(process.stdout, 'drain');
}

const environment = (): Values => new Map(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
const show = (lines: readonly string[]) => { for (const line of lines) console.log(line); };

/** Takes `--name value` and `--name` out of the arguments. */
function options(args: string[], withValue: string[], alone: string[] = []) {
  const found: Record<string, string | undefined> = {}, rest: string[] = [];
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!;
    if (withValue.includes(arg) && args[at + 1] !== undefined) found[arg] = args[++at];
    else if (alone.includes(arg)) found[arg] = 'yes';
    else if (arg.startsWith('--')) throw new CommandError(`Unknown option ${printable(arg)}`);
    else rest.push(arg);
  }
  return { found, rest };
}

function one(args: string[], what: string): string {
  if (args.length !== 1 || !args[0]) throw new CommandError(`Give ${what}`);
  return args[0];
}
const name = (args: string[]) => args.length ? checkName(one(args, 'the name of a database')) : undefined;

function certificateEnd(host: string, address: string): Promise<string> {
  return new Promise(resolve => {
    // Only the date is read here. Whether browsers trust the certificate is checked by the script, with curl.
    const socket = connect({ host: address, port: 443, servername: host, rejectUnauthorized: false, timeout: 5000 });
    const end = (text: string) => { socket.destroy(); resolve(text); };
    socket.once('secureConnect', () => {
      const until = Date.parse(socket.getPeerCertificate().valid_to);
      end(Number.isNaN(until) ? 'no certificate yet' : `${new Date(until).toISOString().slice(0, 10)} (renewed by itself)`);
    });
    socket.once('timeout', () => end('no certificate yet'));
    socket.once('error', () => end('no certificate yet'));
  });
}

const commands: Record<string, Command> = {
  'new-settings': async () => { console.log(formatFiles(newSettings(parseValues(await readInput(), 'The answers')))); },
  'restored-settings': async () => { console.log(formatFiles(restoredSettings(await readInput()))); },
  'allow-frame': async args => { const address = one(args, 'an address'); process.stdout.write(allowFrame(await readInput(), address)); },
  'check-settings': async () => { checkService(onlyKnown(parseValues(await readInput(), 'service.env'), 'service.env')); console.log('The settings are complete.'); },
  'check-change': async () => { const { keys } = checkChange(await readInput()); show(['The settings are complete.', ...(keys ? ['keys'] : [])]); },
  'check-mail': async args => { console.log(await checkMail(checkService(environment()), args.length ? one(args, 'one address') : undefined)); },
  'prepare-database': async args => { const { found, rest } = options(args, [], ['--empty']); await prepareDatabase(name(rest), found['--empty'] !== undefined); },
  'migrate-database': async args => { await migrateDatabase(name(args)); },
  'database-version': async args => { console.log(await withAdmin(schemaVersion, name(args)) ?? 'none'); },
  'supported-database-version': async () => { console.log(SCHEMA_VERSION); },
  'list-databases': async () => { show((await listDatabases()).map(row => `${row.name} ${row.bytes}`)); console.log('complete'); },
  'swap-database': async args => {
    if (args.length !== 2) throw new CommandError('Give both names');
    console.log(await swapDatabase(args[0]!, args[1]!) ? 'swapped' : 'new');
  },
  'delete-database': async args => { const { found, rest } = options(args, [], ['--empty']); await deleteDatabase(one(rest, 'the name of a database'), found['--empty'] !== undefined); },
  'describe-database': async args => { console.log(JSON.stringify(await describeDatabase(name(args)))); },
  'compare-databases': async args => {
    const [before, after] = args;
    if (!before || args.length > 2) throw new CommandError('Give both names, or one and the description of the other on the input');
    show(compareDatabases(await describeDatabase(checkName(before)), after ? await describeDatabase(checkName(after)) : parseDescription(await readInput(512 * 1024 * 1024))));
  },
  'check-database': async args => {
    const { lines, problems } = await checkDatabase(checkService(environment()), name(args));
    show(lines.map(printable));
    show(problems.slice(0, 20).map(printable));
    if (problems.length > 20) console.log(`and ${problems.length - 20} more`);
    if (problems.length) throw new CommandError(`The check found ${problems.length} ${problems.length === 1 ? 'problem' : 'problems'}.`);
    console.log('Everything fits together.');
  },
  sorting: async () => { show(await describeSorting()); },
  waiting: async args => { show(await waiting(name(args))); },
  status: async () => {
    await withAdmin(async client => {
      const jobs = (await client.query<{ kind: string; count: number }>("SELECT data->>'kind' AS kind,count(*)::int AS count FROM esign.jobs WHERE failed GROUP BY 1 ORDER BY 1")).rows;
      console.log(`Failed jobs: ${jobs.length ? jobs.map(row => `${row.count} ${row.kind}`).join(', ') + '. See the logs, then: osedocsign operator retry-failed' : 'none'}`);
      console.log(`Database: ${Math.ceil((await client.query('SELECT pg_database_size(current_database()) AS bytes')).rows[0].bytes / 2 ** 20)} MB, version ${await schemaVersion(client)}`);
    });
    show((await waiting()).slice(0, 1));
    show(await describeSorting());
  },
  'certificate-end': async args => { if (args.length !== 2) throw new CommandError('Give a name and an address'); console.log(await certificateEnd(args[0]!, args[1]!)); },
  product: async args => {
    const { found, rest } = options(args, ['--scopes']);
    const made = await makeProduct(one(rest, 'the name of the product, in quotation marks when it has spaces'), found['--scopes']);
    show([`Account: ${made.account}`, `Key id: ${made.apiKeyId}`, `Key: ${made.plaintext}`, 'The key is shown only this once. Keep it on the server of your product and never in a browser.']);
  },
  products: async () => { show(await describeProducts()); },
  'new-key': async args => {
    const { found, rest } = options(args, ['--scopes'], ['--replace']);
    const made = await makeKey(one(rest, 'the name of the product'), { scopes: found['--scopes'], replace: found['--replace'] !== undefined });
    show([`Account: ${made.account}`, `Key id: ${made.apiKeyId}`, `Key: ${made.plaintext}`, 'The key is shown only this once. Keep it on the server of your product and never in a browser.',
      ...(made.ended.length ? [`Revoked: ${made.ended.join(', ')}`] : [])]);
  },
  revoke: async args => { await endKey(one(args, 'the id of the key, which starts with key_')); console.log('Key revoked. Screens that it opened are closed too.'); },
  company: async args => {
    const { found, rest } = options(args, [], ['--again']);
    if (rest.length !== 3) throw new CommandError('Use: company NAME EMAIL "NAME OF ITS MANAGER"');
    await makeCompany(checkService(environment()), rest[0]!, rest[1]!, rest[2]!, found['--again'] !== undefined, line => console.log(line));
  },
  'server-person': async args => { const { found, rest } = options(args, ['--company']); await runServerPerson(checkService(environment()), rest, found['--company'], line => console.log(line)); },
  people: async () => { show(await describePeople(checkService(environment()).signIn)); },
  'end-sign-ins': async () => { await endSignIns(); console.log('Everybody is signed out, and codes that were given out no longer work.'); },
  'encrypt-backup': async () => { const { password, rest } = await readPassword(process.stdin); await writeAll(encryptBackup(password, rest)); },
  'decrypt-backup': async () => { const { password, rest } = await readPassword(process.stdin); await writeAll(decryptBackup(password, rest)); },
};

export const isServerCommand = (command: string | undefined): command is string => command !== undefined && Object.hasOwn(commands, command);

export async function runServerCommand([command, ...args]: string[]) {
  try { await commands[command!]!(args); }
  catch (error) {
    if (error instanceof CommandError) throw error;
    const { code, errorClass } = describeError(error);
    throw new CommandError(`The command did not work (${code ?? errorClass}).`, { cause: error });
  }
}
