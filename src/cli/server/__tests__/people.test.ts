import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrl } from '../../../store/__tests__/database.js';
import { integration } from '../../../__tests__/integration-fixture.js';
import { withAdmin } from '../database.js';
import { describePeople, makeCompany, runServerPerson } from '../people.js';
import { describeProducts, makeProduct } from '../products.js';

let f: Awaited<ReturnType<typeof integration>>;
const environment = { ...process.env };
describe.skipIf(!databaseUrl)('people on a server of the script', () => {
beforeAll(async () => {
  f = await integration({ SIGN_IN: 'email' });
  process.env.DATABASE_URL = f.env.DATABASE_URL;
  process.env.ADMIN_DATABASE_URL = f.db.adminUrl;
});
afterAll(async () => { process.env = environment; await f.close(); });
const collect = async (work: (write: (line: string) => void) => Promise<void>) => { const lines: string[] = []; await work(line => lines.push(line)); return lines; };
const person = (args: string[], company?: string) => collect(write => runServerPerson(f.config, args, company, write));
const company = (name: string, email: string, who: string, again = false) => collect(write => makeCompany(f.config, name, email, who, again, write));
const code = (lines: string[]) => /^Setup code: ([0-9A-Z]{5}-[0-9A-Z]{5})$/m.exec(lines.join('\n'))![1];

it('makes a company with its manager once, and goes on with one that was cut off', async () => {
  expect(await person(['list'])).toEqual([expect.stringContaining('Nobody can sign in here yet')]);
  await expect(person(['add', 'ben@example.com', 'Ben', 'sender'])).rejects.toThrow('Begin with: company');
  const first = await company('Example Ltd', 'ada@example.com', 'Ada');
  await expect(company('example ltd', 'eve@example.com', 'Eve')).rejects.toThrow('already');
  // Nobody has seen the first code, so the same people get another one and no second company.
  const second = await company('Example Ltd', 'ada@example.com', 'Ada', true);
  expect(code(second)).not.toBe(code(first));
  await company('Cut Off Early Ltd', 'kim@example.com', 'Kim', true);
  expect((await withAdmin(client => client.query('SELECT count(*)::int AS count FROM esign.accounts'))).rows[0].count).toBe(2);
  for (const [name, email, who, message] of [['', 'x@example.com', 'X', 'COMPANY'], ['X', 'x', 'X', 'MANAGER_EMAIL'], ['X', 'x@example.com', '', 'MANAGER_NAME']] as const) await expect(company(name, email, who)).rejects.toThrow(message);
});

it('needs no account id, and asks for the company only when there are several', async () => {
  await expect(person(['add', 'ben@example.com', 'Ben', 'sender'])).rejects.toThrow('Say which company');
  await expect(person(['add', 'ben@example.com', 'Ben', 'sender'], 'Nowhere')).rejects.toThrow('no account with this name');
  expect(await person(['add', 'ben@example.com', 'Ben Sender', 'sender'], 'EXAMPLE LTD')).toEqual(['Added as sender.']);
  await person(['remove', 'kim@example.com'], 'Cut Off Early Ltd');
  expect(code(await person(['new-device', 'ada@example.com']))).toHaveLength(11);
  const list = await person(['list']);
  expect(list).toEqual([expect.stringMatching(/^Example Ltd {2}acc_/), '  ada@example.com\tAda\tmanager\tno device yet', '  ben@example.com\tBen Sender\tsender']);
  expect(await describePeople(true)).toEqual(['  ada@example.com  Ada, manager of Example Ltd', '  ben@example.com  Ben Sender, sender of Example Ltd']);
  expect(await describePeople(false)).toEqual([]);
  await person(['remove', 'BEN@example.com']);
  await expect(person(['remove', 'ben@example.com'])).rejects.toThrow('Nobody with this email address');
  for (const wrong of [[], ['add', 'x@example.com'], ['list', 'acc_x'], ['toString'], ['remove']]) await expect(person(wrong)).rejects.toThrow('Use: person list');
  await expect(person(['add', 'x', 'X', 'sender'])).rejects.toThrow('Invalid email');
});

it('shows the way out when the only manager with a device has to go, as after a restore', async () => {
  const ada = (await withAdmin(client => client.query("SELECT account_id AS account,id FROM esign.members WHERE data->>'email'='ada@example.com'"))).rows[0];
  await withAdmin(client => client.query("INSERT INTO esign.passkeys VALUES($1,'psk_ada',$2)", [ada.account, { id: 'psk_ada', accountId: ada.account, memberId: ada.id, credentialId: 'ada', publicKey: '', createdAt: '2027-01-01T00:00:00.000Z', removedAt: null }]));
  await expect(person(['remove', 'ada@example.com'])).rejects.toThrow(/person new-device.*person remove/s);
  await person(['new-device', 'ada@example.com']);
  await person(['remove', 'ada@example.com']);
  expect(code(await person(['add', 'dora@example.com', 'Dora', 'manager'], 'Example Ltd'))).toHaveLength(11);
});

it('does not call a company a product', async () => {
  await makeProduct('My product');
  const products = (await describeProducts()).join('\n');
  expect(products).toContain('My product');
  expect(products).not.toContain('Example Ltd');
});
});
