import pg from 'pg';
import { expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { API_ROUTES } from '../../contract/index.js';
import { officeFixture, refused } from './fixture.js';

test.skipIf(!databaseUrl)('a session that has to be confirmed ends by itself, and only the software that opened it can keep it open', async () => {
  const t = await officeFixture();
  const admin = new pg.Client({ connectionString: t.f.db.adminUrl });
  await admin.connect();
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const person = (id: string) => ({ id, name: 'Person ' + id });
  /** Moves the clock for one person, as if that time had passed since the last confirmation. */
  const later = (id: string, minutes: number, more = {}) => admin.query("UPDATE esign.office_sessions SET data=data||$2::jsonb WHERE data->'person'->>'id'=$1", [id, { confirmedAt: ago(minutes), ...more }]);
  const confirm = async (personId: string, { role, key = t.account.apiKey }: { role?: string; key?: string } = {}) => {
    const response = await t.send('POST', API_ROUTES.confirmOfficeSessions.path, key, { personId, role }, null);
    expect(response.status).toBe(200);
    return (await response.json() as { confirmed: number }).confirmed;
  };
  const every = { confirmEveryMinutes: 5 };
  try {
    // The time starts when the link is opened, and a link that nobody opened has nothing to confirm.
    const link = await t.link(person('ann'), every);
    expect(await confirm('ann')).toBe(0);
    const { token } = await (await t.start(link.code)).json() as { token: string }, ann = t.use(token);
    const left = async () => (Date.parse((await ann.ok('openOffice')).expiresAt) - Date.now()) / 60_000;
    expect(await left()).toBeGreaterThan(4.5); expect(await left()).toBeLessThanOrEqual(5);
    await later('ann', 4);
    expect(await left()).toBeLessThanOrEqual(1);
    expect(await confirm('ann', { role: 'sender' })).toBe(1);
    expect(await left()).toBeGreaterThan(4.5);
    // Without a confirmation it ends exactly like an ended one, and nothing brings it back.
    await later('ann', 5.1);
    expect(await confirm('ann')).toBe(0);
    await refused(ann.call('openOffice'), 401, 'office_session_ended');
    await later('ann', 0);
    await refused(ann.call('openOffice'), 401, 'office_session_ended');
    expect(await confirm('ann')).toBe(0);

    // What the software filled in is erased as well.
    const document = await t.f.account(t.service).then(() => t.account.client.uploadPdf(t.f.bytes, 'a.pdf'));
    const bob = await t.open(person('bob'), { ...every, start: { documentId: document.id, title: 'Findme' } });
    await later('bob', 6);
    await refused(bob.call('openOfficeStart'), 401, 'office_session_ended');
    expect(JSON.stringify((await admin.query('SELECT data FROM esign.office_sessions')).rows)).not.toContain('Findme');

    // Not by another account, not by another key with a person of the same id, and not in a role the person no longer has.
    const eve = await t.open(person('eve'), { ...every, role: 'manager' });
    await later('eve', 3);
    const other = await t.f.account(t.service), second = await t.service.keys.createKey({ accountId: t.account.accountId, label: 'Other product', scopes: ['sessions:create'], expiresAt: null });
    expect([await confirm('eve', { key: other.apiKey }), await confirm('eve', { key: second.plaintext }), await confirm('eve', { role: 'sender' }), await confirm('nobody')]).toEqual([0, 0, 0, 0]);
    expect((Date.parse((await eve.ok('openOffice')).expiresAt) - Date.now()) / 60_000).toBeLessThanOrEqual(2);
    expect(await confirm('eve', { role: 'manager' })).toBe(1);
    await refused(t.send('POST', API_ROUTES.confirmOfficeSessions.path, eve.token, { personId: 'eve' }), 401, 'unauthorized');

    // A confirmation replaces no other end: unused for too long, ended by the software, or a session that needs none.
    const idle = await t.open(person('idle'), every);
    await later('idle', 1, { lastUsedAt: ago(31) });
    expect(await confirm('idle')).toBe(0);
    await refused(idle.call('openOffice'), 401, 'office_session_ended');
    const old = await t.open(person('old'), every);
    await later('old', 1, { startedAt: ago(8 * 60 + 1) });
    expect(await confirm('old')).toBe(0);
    await refused(old.call('openOffice'), 401, 'office_session_ended');
    await t.send('POST', API_ROUTES.endOfficeSessions.path, t.account.apiKey, { personId: 'eve' });
    expect(await confirm('eve')).toBe(0);
    await refused(eve.call('openOffice'), 401, 'office_session_ended');
    const plain = await t.open(person('plain'));
    await later('plain', 60);
    expect(await confirm('plain')).toBe(0);
    await plain.ok('openOffice');

    // Every open page asks by itself, so this never uses up what the real work needs.
    await admin.query('DELETE FROM esign.rate_limits');
    for (let n = 0; n < 13; n++) await Promise.all(Array.from({ length: 10 }, () => confirm('plain')));
    expect((await t.send('GET', '/v1/signature-requests', t.account.apiKey)).status).toBe(200);

    for (const confirmEveryMinutes of [0, 4, 61, 5.5, '15', null])
      await refused(t.send('POST', API_ROUTES.createOfficeSession.path, t.account.apiKey, { person: person('x'), confirmEveryMinutes }), 400, 'invalid_request');
    for (const body of [{}, { personId: '' }, { personId: 'x', role: 'owner' }, { personId: 'x', extra: 1 }])
      await refused(t.send('POST', API_ROUTES.confirmOfficeSessions.path, t.account.apiKey, body), 400, 'invalid_request');
  } finally { await admin.end(); await t.close(); }
}, 45_000);
