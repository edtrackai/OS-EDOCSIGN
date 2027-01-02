import { expect, test } from 'vitest';
import { PEOPLE_ROUTES, type PeopleRouteName } from '../../contract/index.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { until } from '../../__tests__/integration-fixture.js';
import { officeFixture, refused } from '../../office/__tests__/fixture.js';
import { giveDevice, giveSignIn, server } from './fixture.js';

async function setup() {
  const t = await officeFixture({ SIGN_IN: 'email' }), { store, members, office } = t.service, a = t.account.accountId;
  const call = (token: string, name: PeopleRouteName, memberId = '', body: unknown = {}) => {
    const route = PEOPLE_ROUTES[name];
    return fetch(t.f.config.baseUrl + route.path.replace(':memberId', memberId), { method: route.method, headers: { authorization: 'Bearer ' + token, ...(route.method === 'GET' ? {} : { 'content-type': 'application/json' }) }, ...(route.method === 'GET' ? {} : { body: JSON.stringify(body) }) });
  };
  const enter = async (memberId: string, account = a, confirmedMinutesAgo: number | null = 0) => {
    const signIn = await giveSignIn(store, account, memberId, 'passkey', { confirmedAt: confirmedMinutesAgo === null ? null : new Date(Date.now() - confirmedMinutesAgo * 60_000).toISOString() });
    return { signIn, token: (await office.openFor(signIn)).token };
  };
  const manager = async (name: string, account = a) => { const { memberId } = await members.add(account, { name, email: name.toLowerCase() + '@example.com', role: 'manager' }, server); await giveDevice(store, account, memberId); return memberId; };
  return { ...t, a, store, members, office, call, enter, manager };
}
const everything = (memberId: string) => [['listPeople', ''], ['addPerson', '', { name: 'New', email: 'new@example.com', role: 'manager' }], ['removePerson', memberId], ['changePersonRole', memberId, { role: 'manager' }], ['newPersonDevice', memberId]] as [PeopleRouteName, string, unknown?][];

test.skipIf(!databaseUrl)('only a manager who signed in here sees and changes people, and only in their own account', async () => {
  const t = await setup();
  try {
    const boss = await t.manager('Boss'), { memberId } = await t.members.add(t.a, { name: 'Sen', email: 'sen@example.com', role: 'sender' }, server), before = await t.members.list(t.a);
    // A manager of connected software has every right over documents, and none here.
    const software = (await t.open({ id: 'staff-1', name: 'Staff' }, { role: 'manager' })).token, sender = (await t.office.openFor(await giveSignIn(t.store, t.a, memberId))).token;
    for (const token of [software, sender]) for (const [name, id, body] of everything(boss)) await refused(await t.call(token, name, id, body), 403, 'insufficient_scope');
    for (const [name, id, body] of everything(boss)) await refused(await t.call('ost_' + 'a'.repeat(43), name, id, body), 401, 'office_session_ended');
    // The API key of the account is no way in either.
    for (const [name, id, body] of everything(boss)) await refused(await t.call(t.account.apiKey, name, id, body), 401, 'office_session_ended');
    expect(await t.members.list(t.a)).toEqual(before);

    const { token } = await t.enter(boss), b = (await t.service.keys.createAccount('Other Ltd')).id, stranger = await t.manager('Stranger', b);
    const list: any = await (await t.call(token, 'listPeople')).json();
    expect(list.data.map(({ name, role, devices }: { name: string; role: string; devices: number }) => [name, role, devices])).toEqual([['Boss', 'manager', 1], ['Sen', 'sender', 0]]);
    expect(Object.keys(list.data[0]).sort()).toEqual(['addedAt', 'devices', 'email', 'id', 'name', 'role']);
    for (const [name, id, body] of everything(stranger).slice(2)) await refused(await t.call(token, name, id, body), 404, 'not_found');
    for (const body of [{}, { name: 'X', email: 'x', role: 'sender' }, { name: 'X', email: 'x@example.com', role: 'owner' }, { name: 'X', email: 'x@example.com', role: 'sender', id: 'mem_1' }]) await refused(await t.call(token, 'addPerson', '', body), 400, 'invalid_request');
  } finally { await t.close(); }
}, 40_000);

test.skipIf(!databaseUrl)('a change needs the device within the last ten minutes, and reading does not', async () => {
  const t = await setup();
  try {
    const boss = await t.manager('Boss'), other = await t.manager('Other');
    for (const minutes of [null, 10, 60]) {
      const { token } = await t.enter(boss, t.a, minutes), before = await t.members.list(t.a);
      for (const [name, id, body] of everything(other).slice(1)) await refused(await t.call(token, name, id, body), 403, 'confirmation_required');
      expect((await t.call(token, 'listPeople')).status).toBe(200);
      expect(await t.members.list(t.a)).toEqual(before);
    }
    const { token } = await t.enter(boss, t.a, 9);
    expect((await t.call(token, 'addPerson', '', { name: 'New', email: 'new@example.com', role: 'sender' })).status).toBe(201);
    // The sign-in of a colleague who confirmed does not count for this one.
    const { signIn } = await t.enter(other);
    await expect(t.members.remove(t.a, other, { memberId: boss, signInId: signIn.id, ip: null, userAgent: null })).rejects.toMatchObject({ code: 'office_session_ended' });
    // Signed out while the change was waiting for its turn.
    const gone = (await t.enter(boss)).signIn;
    await t.store.forAccount(t.a, tx => tx.endSignIn(gone.id, new Date().toISOString()));
    await expect(t.members.remove(t.a, other, { memberId: boss, signInId: gone.id, ip: null, userAgent: null })).rejects.toMatchObject({ code: 'office_session_ended' });
    await expect(t.members.remove(t.a, other, { memberId: boss, ip: null, userAgent: null })).rejects.toMatchObject({ code: 'office_session_ended' });
  } finally { await t.close(); }
}, 40_000);

test.skipIf(!databaseUrl)('every manager gets an email about a new manager and a new device, with the code in none of them, and what is open ends', async () => {
  const t = await setup();
  try {
    const boss = await t.manager('Boss'), other = await t.manager('Other'), { token } = await t.enter(boss), codes: string[] = [];
    /** Who got what after this change. */
    const mails = async (work: () => Promise<Response>, expected: number) => {
      const before = t.f.mail.length, response = await work();
      expect(response.status).toBeLessThan(300);
      const made: any = response.status === 204 ? null : await response.json();
      if (made?.setupCode) codes.push(made.setupCode);
      if (expected) await until(() => t.f.mail.length >= before + expected ? true : undefined);
      else await new Promise(resolve => setTimeout(resolve, 300));
      return { made, mail: t.f.mail.slice(before).map(({ to, subject, text }) => [to.email, subject, text]).sort() };
    };
    const added = await mails(() => t.call(token, 'addPerson', '', { name: 'New', email: 'New@example.com', role: 'manager' }), 3);
    expect(added.mail.map(([to]) => to)).toEqual(['boss@example.com', 'new@example.com', 'other@example.com']);
    expect(added.mail[0]!.slice(1)).toEqual(['New manager for Test account', `Hello Boss,\n\nBoss made New (new@example.com) a manager of Test account at ${t.f.config.baseUrl}.\nManagers see all documents of Test account and can add and remove people.\nIf this is not right, remove this person now under People, or ask whoever runs the server.\n`]);
    const sender = await mails(() => t.call(token, 'addPerson', '', { name: 'Sen', email: 'sen@example.com', role: 'sender' }), 0);
    expect([sender.made.setupCode, sender.mail]).toEqual([null, []]);
    const open = (await t.office.openFor(await giveSignIn(t.store, t.a, sender.made.memberId))).token;
    const promoted = await mails(() => t.call(token, 'changePersonRole', sender.made.memberId, { role: 'manager' }), 4);
    expect(promoted.mail.map(([to]) => to)).toEqual(['boss@example.com', 'new@example.com', 'other@example.com', 'sen@example.com']);
    expect(await t.office.authenticate(open)).toBeNull();
    const others = (await t.enter(other)).token, replaced = await mails(() => t.call(token, 'newPersonDevice', other), 4);
    expect(replaced.mail[0]!.slice(1)).toEqual(['New device for a manager of Test account', expect.stringContaining('Boss took away the devices of Other (other@example.com), manager of Test account')]);
    expect(await t.office.authenticate(others)).toBeNull();
    for (const code of codes) expect(JSON.stringify(t.f.mail)).not.toContain(code.slice(0, 5));
    expect(codes).toHaveLength(3);
    expect((await mails(() => t.call(token, 'removePerson', other), 0)).mail).toEqual([]);
    // The one who is left cannot go.
    await refused(await t.call(token, 'removePerson', boss), 409, 'last_manager');
    expect((await t.members.list(t.a)).map(({ name }) => name)).toEqual(['Boss', 'New', 'Sen']);
  } finally { await t.close(); }
}, 60_000);
