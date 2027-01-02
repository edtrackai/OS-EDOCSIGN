import pg from 'pg';
import { expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { API_ROUTES, LIMITS, OFFICE_ROUTES, type OfficeRouteName } from '../../contract/index.js';
import { officeFixture, people, refused } from './fixture.js';

test.skipIf(!databaseUrl)('a link works once, a session ends in every way it should, and each credential works only where it belongs', async () => {
  const t = await officeFixture();
  const admin = new pg.Client({ connectionString: t.f.db.adminUrl });
  await admin.connect();
  const change = (person: string, values: Record<string, string>) =>
    admin.query("UPDATE esign.office_sessions SET data=data||$2::jsonb WHERE data->'person'->>'id'=$1", [person, values]);
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const person = (id: string) => ({ id, name: 'Person ' + id, email: id + '@example.com' });
  try {
    // Ten browsers race for one link: exactly one wins.
    const { url, code } = await t.link();
    expect(url.startsWith(t.base + '/office#c=')).toBe(true);
    const results = await Promise.all(Array.from({ length: 10 }, () => t.start(code)));
    expect(results.map(r => r.status).sort()).toEqual([201, ...Array(9).fill(401)]);
    const stored = JSON.stringify((await admin.query('SELECT data FROM esign.office_sessions')).rows);
    const { token } = await results.find(r => r.status === 201)!.json() as { token: string };
    expect(stored).not.toContain(code);
    expect(stored).not.toContain(token.slice(4));

    const old = await t.link(person('late'));
    await change('late', { codeExpiresAt: ago(1) });
    await refused(t.start(old.code), 401, 'office_session_ended');
    await refused(t.start('a'.repeat(43)), 401, 'office_session_ended');

    const idle = await t.open(person('idle'));
    await change('idle', { lastUsedAt: ago(LIMITS.officeIdleMinutes * 60_000 - 20_000) });
    await idle.ok('openOffice');
    await change('idle', { lastUsedAt: ago(LIMITS.officeIdleMinutes * 60_000 + 1000) });
    await refused(idle.call('openOffice'), 401, 'office_session_ended');
    const long = await t.open(person('long'));
    await change('long', { startedAt: ago(LIMITS.officeMaxHours * 3_600_000 + 1000) });
    await refused(long.call('openOffice'), 401, 'office_session_ended');

    // Using the page is written down, so somebody who keeps working is not cut off.
    const active = await t.open(person('active'));
    await change('active', { lastUsedAt: ago(20 * 60_000) });
    await active.ok('openOffice');
    const [{ used }] = (await admin.query("SELECT data->>'lastUsedAt' AS used FROM esign.office_sessions WHERE data->'person'->>'id'='active'")).rows as [{ used: string }];
    expect(Date.now() - Date.parse(used)).toBeLessThan(60_000);

    // A new role ends the sessions in the old one. The same role leaves them open.
    const boss = await t.open(person('boss'), { role: 'manager' });
    const alsoBoss = await t.open(person('boss'), { role: 'manager' });
    await boss.ok('openOffice');
    const demoted = await t.open(person('boss'));
    for (const user of [boss, alsoBoss]) await refused(user.call('openOffice'), 401, 'office_session_ended');
    expect((await demoted.ok('openOffice')).role).toBe('sender');
    // Also when the software asks for both at the same moment: only one role is left.
    for (let round = 0; round < 8; round++) {
      const links = await Promise.all([t.link(person('both' + round), { role: 'manager' }), t.link(person('both' + round))]);
      expect((await Promise.all(links.map(link => t.start(link.code)))).map(response => response.status).sort()).toEqual([201, 401]);
    }
    await admin.query('DELETE FROM esign.rate_limits');

    const left = await t.open(person('left')), again = await t.open(person('left')), unused = await t.link(person('left')), stays = await t.open(person('stays'));
    const other = await t.f.account(t.service);
    expect(await (await t.send('POST', API_ROUTES.endOfficeSessions.path, other.apiKey, { personId: 'left' })).json()).toEqual({ ended: 0 });
    await left.ok('openOffice');
    expect(await (await t.send('POST', API_ROUTES.endOfficeSessions.path, t.account.apiKey, { personId: 'left' })).json()).toEqual({ ended: 3 });
    for (const user of [left, again]) await refused(user.call('openOffice'), 401, 'office_session_ended');
    await refused(t.start(unused.code), 401, 'office_session_ended');
    await stays.ok('openOffice');
    await stays.ok('endOffice');
    await refused(stays.call('openOffice'), 401, 'office_session_ended');
    await admin.query('DELETE FROM esign.rate_limits');

    // The key that vouched is revoked or runs out: its sessions and unused links stop at once.
    const key = async (expiresAt: string | null) => t.service.keys.createKey({ accountId: t.account.accountId, label: 'Office', scopes: ['sessions:create'], expiresAt });
    const first = await key(null), second = await key(new Date(Date.now() + 3_600_000).toISOString());
    const byFirst = await t.open(person('first'), {}, first.plaintext), linkByFirst = await t.link(person('first'), {}, first.plaintext);
    const bySecond = await t.open(person('second'), {}, second.plaintext);
    expect(Date.parse((await bySecond.ok('openOffice')).expiresAt)).toBeLessThanOrEqual(Date.now() + 3_600_000);
    await t.service.keys.revokeKey(t.account.accountId, first.apiKeyId);
    await refused(byFirst.call('openOffice'), 401, 'office_session_ended');
    await refused(t.start(linkByFirst.code), 401, 'office_session_ended');
    await admin.query("UPDATE esign.keys SET data=jsonb_set(data,'{expiresAt}',to_jsonb($2::text)) WHERE id=$1", [second.apiKeyId, ago(1000)]);
    await refused(bySecond.call('openOffice'), 401, 'office_session_ended');

    // Only a key with the extra right can name a manager.
    const plain = await key(null);
    const denied = await t.send('POST', API_ROUTES.createOfficeSession.path, plain.plaintext, { person: people.ann, role: 'manager' });
    expect((await denied.clone().json() as { error: { issues: { path: string }[] } }).error.issues.map(issue => issue.path)).toEqual(['sessions:create_manager']);
    await refused(Promise.resolve(denied), 403, 'insufficient_scope');
    const onlyManager = await t.service.keys.createKey({ accountId: t.account.accountId, label: 'Odd', scopes: ['sessions:create_manager'], expiresAt: null });
    await refused(t.send('POST', API_ROUTES.createOfficeSession.path, onlyManager.plaintext, { person: people.ann }), 403, 'insufficient_scope');
    for (const body of [{}, { person: { ...people.ann, id: '' } }, { person: { ...people.ann, id: ' ann' } }, { person: { ...people.ann, id: 'ann ' } }, { person: people.ann, role: 'owner' }, { person: { ...people.ann, admin: true } }, { person: people.ann, extra: 1 }])
      await refused(t.send('POST', API_ROUTES.createOfficeSession.path, plain.plaintext, body), 400, 'invalid_request');

    // An office token is no API key, an API key is no office token.
    const ann = await t.open();
    await admin.query('DELETE FROM esign.rate_limits');
    for (const route of [API_ROUTES.listRequests, API_ROUTES.createOfficeSession])
      await refused(t.send(route.method, route.path, ann.token), 401, 'unauthorized');
    await refused(t.send('GET', '/link/sign/req_' + 'a'.repeat(26), ann.token), 404, 'link_invalid');
    for (const name of Object.keys(OFFICE_ROUTES).filter(name => name !== 'startOffice') as OfficeRouteName[]) {
      const route = OFFICE_ROUTES[name], path = route.path.replace(':requestId', 'req_' + 'a'.repeat(26)).replace(':file', 'original');
      for (const credential of [t.account.apiKey, '', 'ost_' + 'a'.repeat(43)]) {
        await admin.query('DELETE FROM esign.rate_limits');
        await refused(t.send(route.method, path, credential), 401, 'office_session_ended');
      }
    }
  } finally { await admin.end(); await t.close(); }
}, 60_000);
