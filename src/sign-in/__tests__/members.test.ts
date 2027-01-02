import { expect, test } from 'vitest';
import { LIMITS, type MemberActor, type SignInMethod } from '../../contract/index.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { runPersonCommand, validateCommand } from '../../cli/index.js';
import { officeFixture, refused } from '../../office/__tests__/fixture.js';
import { createCodeHashes, newCode, readCode, showCode } from '../codes.js';
import { giveDevice, giveSignIn, memberFixture, server } from './fixture.js';

const ada = { name: 'Ada Lovelace', email: 'ada@example.com', role: 'manager' as const }, ben = { name: 'Ben Sender', email: 'ben@example.com', role: 'sender' as const };

test('a code is read however people type it, and nothing else is a code', () => {
  for (const typed of ['K7QPM-3MXD0', 'k7qpm3mxd0', ' k7qpm - 3mxdo ', 'K7QPM\u20133MXDO', 'K7 QP M3 MX DO']) expect(readCode(typed), typed).toBe('K7QPM3MXD0');
  expect(readCode('iIlLo-OO111')).toBe('1111000111');
  for (const wrong of ['', 'K7QPM-3MXD', 'K7QPM-3MXD00', 'K7QPM-3MXDU', 'K7QPM-3MXD!', '\u212a7QPM-3MXD', 'K'.repeat(101)]) expect(readCode(wrong), wrong).toBeNull();
  const codes = Array.from({ length: 2000 }, newCode);
  expect(new Set(codes).size).toBe(2000);
  expect(codes.every(code => readCode(showCode(code)) === code)).toBe(true);
  expect(new Set(codes.join(''))).toHaveLength(32);
  // The same code is something else for another person, another purpose and another key.
  const one = createCodeHashes(Buffer.alloc(32, 1)), two = createCodeHashes(Buffer.alloc(32, 2));
  expect(new Set([one.email('a', 'X'), one.email('b', 'X'), one.setup('a', 'X'), two.email('a', 'X')]).size).toBe(4);
});

test.skipIf(!databaseUrl)('people are added once for each address, and every change is written down', async () => {
  const f = await memberFixture();
  try {
    const a = await f.account();
    const first = await f.members.add(a, { ...ada, email: ' Ada@Example.COM ' }, server), second = await f.members.add(a, ben, { memberId: first.memberId, ip: '192.0.2.1', userAgent: 'Browser' });
    expect([readCode(first.setupCode!), second.setupCode]).toEqual([first.setupCode, null]);
    await expect(f.members.add(a, { ...ben, email: 'BEN@example.com' }, server)).rejects.toMatchObject({ code: 'member_exists' });
    await expect(f.members.add(a, { ...ben, email: 'nobody' }, server)).rejects.toThrow();
    await expect(f.members.add('acc_' + 'x'.repeat(26), ben, server)).rejects.toMatchObject({ code: 'not_found' });
    // The setup code itself is nowhere in the database, and its HMAC is not a plain hash of it.
    const row = JSON.stringify((await f.admin.query('SELECT data FROM esign.members')).rows) + JSON.stringify((await f.admin.query('SELECT data FROM esign.member_changes')).rows);
    for (const secret of [first.setupCode!, showCode(first.setupCode!)]) expect(row).not.toContain(secret);
    await f.members.remove(a, second.memberId, { memberId: first.memberId, ip: null, userAgent: null });
    const again = await f.members.add(a, ben, server);
    expect(again.memberId).not.toBe(second.memberId);
    await f.members.changeRole(a, again.memberId, 'manager', server);
    await f.members.newDevice(a, again.memberId, server);
    expect(await f.members.list(a)).toEqual([expect.objectContaining({ ...ada, devices: 0 }), expect.objectContaining({ ...ben, role: 'manager', devices: 0 })]);
    const changes = await f.db.store.forAccount(a, tx => tx.listMemberChanges());
    expect(changes.map(({ action, member, by, ip }) => [action, member.id, member.role, by?.email ?? null, ip])).toEqual([
      ['added', first.memberId, 'manager', null, null], ['added', second.memberId, 'sender', 'ada@example.com', '192.0.2.1'], ['removed', second.memberId, 'sender', 'ada@example.com', null],
      ['added', again.memberId, 'sender', null, null], ['role_changed', again.memberId, 'manager', null, null], ['new_device', again.memberId, 'manager', null, null]]);
    // Nobody reaches the people of another account.
    const b = await f.account();
    for (const attempt of [f.members.remove(b, again.memberId, server), f.members.changeRole(b, again.memberId, 'sender', server), f.members.newDevice(b, again.memberId, server)])
      await expect(attempt).rejects.toMatchObject({ code: 'not_found' });
    await expect(f.members.add(b, ben, { memberId: again.memberId, ip: null, userAgent: null })).rejects.toMatchObject({ code: 'insufficient_scope' });
    await expect(f.members.newDevice(a, (await f.members.add(a, { ...ben, email: 'cy@example.com' }, server)).memberId, server)).rejects.toMatchObject({ code: 'invalid_state' });
  } finally { await f.close(); }
}, 30_000);

test.skipIf(!databaseUrl)('the last manager with a device stays, also when two are removed at the same moment', async () => {
  const f = await memberFixture();
  const settle = (work: Promise<unknown>[]) => Promise.all(work.map(each => each.then(() => 'done', error => error.code)));
  try {
    for (let round = 0; round < 6; round++) {
      const a = await f.account(), add = async (email: string) => (await f.members.add(a, { ...ada, email }, server)).memberId;
      const one = await add('one@example.com'), two = await add('two@example.com'), noDevice = await add('three@example.com');
      await giveDevice(f.db.store, a, one); await giveDevice(f.db.store, a, two);
      const as = (memberId: string): MemberActor => ({ memberId, ip: null, userAgent: null });
      // By a command on the server and by each other.
      const byEachOther = round % 2 === 1;
      const answers = await settle([f.members.remove(a, one, byEachOther ? as(two) : server), round % 3 ? f.members.remove(a, two, byEachOther ? as(one) : server) : f.members.changeRole(a, two, 'sender', byEachOther ? as(one) : server)]);
      expect(answers.sort(), String(round)).toEqual(['done', byEachOther ? 'insufficient_scope' : 'last_manager']);
      const left = (await f.members.list(a)).find(person => person.devices)!;
      // Somebody who has no device yet does not count, and can go at any time.
      expect(await settle([f.members.remove(a, left.id, server), f.members.changeRole(a, left.id, 'sender', server)])).toEqual(['last_manager', 'last_manager']);
      await f.members.remove(a, noDevice, server);
      // A new device is the way back, so it works for the last one too.
      expect((await f.members.newDevice(a, left.id, server)).setupCode).toHaveLength(10);
      expect((await f.members.list(a)).find(person => person.id === left.id)?.devices).toBe(0);
    }
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('removing somebody, another role or a new device ends what is open, and the same address added again is somebody else', async () => {
  const t = await officeFixture({ SIGN_IN: 'email' });
  try {
    const { store } = t.service, a = t.account.accountId, members = t.service.members;
    const enter = async (memberId: string, method: SignInMethod = 'email_code') => t.use((await t.service.office.openFor(await giveSignIn(store, a, memberId, method))).token);
    const boss = await members.add(a, ada, server), person = await members.add(a, ben, server);
    const user = await enter(person.memberId), document = await user.draft('Made before');
    expect(await user.ok('openOffice')).toMatchObject({ person: { id: person.memberId, name: ben.name, email: ben.email }, role: 'sender' });
    expect((await user.ok('listOfficeRequests')).data.map((r: { id: string }) => r.id)).toEqual([document.id]);

    let method: SignInMethod = 'email_code';
    for (const [change, role] of [[() => members.changeRole(a, person.memberId, 'manager', server), 'manager'], [() => members.newDevice(a, person.memberId, server), 'manager'], [() => members.remove(a, person.memberId, server), null]] as const) {
      const signIn = await giveSignIn(store, a, person.memberId, method), open = t.use((await t.service.office.openFor(signIn)).token);
      await open.ok('openOffice');
      await change();
      await refused(open.call('openOffice'), 401, 'office_session_ended');
      await expect(t.service.office.openFor(signIn)).rejects.toMatchObject({ code: 'office_session_ended' });
      method = 'passkey';
      // The code from an email alone is never enough for a manager.
      await expect(enter(person.memberId)).rejects.toMatchObject({ code: 'office_session_ended' });
      if (role) expect((await (await enter(person.memberId, method)).ok('openOffice')).role).toBe(role);
      else await expect(enter(person.memberId, method)).rejects.toMatchObject({ code: 'office_session_ended' });
    }
    const successor = await enter((await members.add(a, ben, server)).memberId);
    expect((await successor.ok('listOfficeRequests')).data).toEqual([]);
    await refused(successor.call('getOfficeRequest', { requestId: document.id }), 404, 'not_found');
    expect((await (await enter(boss.memberId, 'passkey')).ok('listOfficeRequests')).data.map((r: { id: string }) => r.id)).toEqual([document.id]);
  } finally { await t.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a session of a person depends on the person, the role, the sign-in, its time and the setting', async () => {
  const t = await officeFixture({ SIGN_IN: 'email' });
  const { default: pg } = await import('pg'), admin = new pg.Client({ connectionString: t.f.db.adminUrl });
  await admin.connect();
  try {
    const { store } = t.service, a = t.account.accountId, { memberId } = await t.service.members.add(a, ben, server);
    const signIn = await giveSignIn(store, a, memberId), ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const { token, view } = await t.service.office.openFor(signIn), user = t.use(token);
    expect(Date.parse(view.expiresAt) - Date.now()).toBeGreaterThan(7.9 * 3_600_000);
    const tables = ['members', 'sign_ins'] as const, saved = await Promise.all(tables.map(async table => (await admin.query(`SELECT id,data FROM esign.${table}`)).rows[0]));
    for (const change of ["UPDATE esign.members SET data=data||'{\"role\":\"manager\"}'", "UPDATE esign.members SET data=data||'{\"removedAt\":\"2027-01-01T00:00:00.000Z\"}'", "UPDATE esign.members SET data=data-'removedAt'", 'DELETE FROM esign.members',
      "UPDATE esign.sign_ins SET data=data||'{\"stage\":\"set_up\"}'", "UPDATE esign.sign_ins SET data=data||'{\"endedAt\":\"2027-01-01T00:00:00.000Z\"}'", "UPDATE esign.sign_ins SET data=data-'endedAt'", "UPDATE esign.sign_ins SET data=data||'{\"memberId\":\"mem_x\"}'",
      'DELETE FROM esign.sign_ins', `UPDATE esign.sign_ins SET data=data||'{"createdAt":"${ago(LIMITS.officeMaxHours * 60 + 1)}"}'`, `UPDATE esign.sign_ins SET data=data||'{"lastUsedAt":"${ago(LIMITS.signInIdleMinutes + 1)}"}'`]) {
      await admin.query(change);
      await refused(user.call('openOffice'), 401, 'office_session_ended');
      await expect(t.service.office.openFor(signIn), change).rejects.toMatchObject({ code: 'office_session_ended' });
      for (const [n, table] of tables.entries()) await admin.query(`INSERT INTO esign.${table} VALUES($1,$2,$3) ON CONFLICT(account_id,id) DO UPDATE SET data=excluded.data`, [a, saved[n].id, saved[n].data]);
      await user.ok('openOffice');
    }
    // A page that was open as a manager does not go on when the same person is only a sender now, and the other way round.
    const { memberId: boss } = await t.service.members.add(a, ada, server), manager = t.use((await t.service.office.openFor(await giveSignIn(store, a, boss, 'passkey'))).token);
    await manager.ok('openOffice');
    await admin.query("UPDATE esign.members SET data=data||'{\"role\":\"sender\"}' WHERE id=$1", [boss]);
    await refused(manager.call('openOffice'), 401, 'office_session_ended');
    await admin.query('DELETE FROM esign.members WHERE id=$1', [boss]); await admin.query("DELETE FROM esign.sign_ins WHERE data->>'memberId'=$1", [boss]);
    // Two hours without use, and using it starts them again.
    await admin.query(`UPDATE esign.sign_ins SET data=data||'{"lastUsedAt":"${ago(LIMITS.signInIdleMinutes - 1)}"}'`);
    await user.ok('openOffice');
    expect(Date.parse((await admin.query("SELECT data->>'lastUsedAt' AS at FROM esign.sign_ins")).rows[0].at)).toBeGreaterThan(Date.now() - 60_000);
    // The same database with the setting taken away.
    const without = await officeService(t);
    try {
      const answer = await fetch(without.base + '/office/session', { headers: { authorization: 'Bearer ' + token } });
      await refused(answer, 401, 'office_session_ended');
      await expect(without.service.office.openFor(signIn)).rejects.toMatchObject({ code: 'office_session_ended' });
    } finally { await without.service.close(); }
  } finally { await admin.end(); await t.close(); }
}, 60_000);

async function officeService(t: Awaited<ReturnType<typeof officeFixture>>) {
  const { startService } = await import('../../index.js'), { createLogger } = await import('../../config/logger.js'), { freePort } = await import('../../__tests__/integration-fixture.js');
  const port = await freePort();
  return { base: 'http://localhost:' + port, service: await startService({ ...t.f.config, port, signIn: false }, { runWorker: false, logger: createLogger(() => {}), mailer: { async send() {} } }) };
}

test.skipIf(!databaseUrl)('the person commands add, list and remove people, and show a setup code once', async () => {
  const f = await memberFixture();
  try {
    const a = await f.account(), run = async (...args: string[]) => { const lines: string[] = []; await runPersonCommand(['person', ...args], f.members, true, line => lines.push(line)); return lines; };
    expect(await run('list', a)).toEqual(['Nobody can sign in to this account.']);
    const added = await run('add', a, 'Ada@example.com', 'Ada Lovelace', 'manager');
    expect(added).toEqual(['Added as manager.', expect.stringMatching(/^Setup code: [0-9A-Z]{5}-[0-9A-Z]{5}$/), expect.stringContaining('works for 24 hours')]);
    expect(await run('add', a, 'ben@example.com', 'Ben Sender', 'sender')).toEqual(['Added as sender.']);
    expect(await run('list', a)).toEqual(['ada@example.com\tAda Lovelace\tmanager\tno device yet', 'ben@example.com\tBen Sender\tsender']);
    expect(await run('new-device', a, 'ada@example.com')).toHaveLength(3);
    await expect(run('new-device', a, 'ben@example.com')).rejects.toThrow('has no device to replace');
    await expect(run('add', a, 'ben@example.com', 'Ben', 'sender')).rejects.toThrow('can already sign in here');
    expect(await run('remove', a, 'BEN@example.com')).toEqual([expect.stringContaining('Removed and signed out')]);
    await expect(run('remove', a, 'ben@example.com')).rejects.toThrow('Nobody with this email address');
    await expect(run('list', 'acc_' + 'x'.repeat(26))).rejects.toThrow('There is no account');
    await giveDevice(f.db.store, a, (await f.members.list(a))[0]!.id);
    await expect(run('remove', a, 'ada@example.com')).rejects.toThrow('last manager');
    const lines: string[] = [];
    await runPersonCommand(['person', 'list', a], f.members, false, line => lines.push(line));
    expect(lines.at(-1)).toContain('SIGN_IN is not set');
    expect(validateCommand(['person', 'list', a])).toBe('person');
    for (const wrong of [[], ['list'], ['add', a, 'x@example.com', 'X'], ['add', a, 'x@example.com', 'X', 'sender', 'more'], ['move', a], ['toString', a]]) expect(() => validateCommand(['person', ...wrong]), wrong.join(' ')).toThrow('Usage');
    expect(() => validateCommand(['person', 'add', a, 'x', 'X', 'sender'])).toThrow('Invalid email');
    expect(() => validateCommand(['person', 'add', a, 'x@example.com', '\u200b', 'sender'])).toThrow('name');
    expect(() => validateCommand(['person', 'add', a, 'x@example.com', 'X', 'owner'])).toThrow('sender or manager');
  } finally { await f.close(); }
}, 30_000);
