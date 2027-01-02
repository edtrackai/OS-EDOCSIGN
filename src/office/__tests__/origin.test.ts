import pg from 'pg';
import { expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { API_ROUTES } from '../../contract/index.js';
import { officeFixture, people, refused } from './fixture.js';

test.skipIf(!databaseUrl)('connected software cannot open, end or confirm a session as a person who signs in here', async () => {
  const t = await officeFixture();
  try {
    const member = 'mem_' + 'a1'.repeat(13);
    await refused(t.send('POST', '/v1/office-sessions', t.account.apiKey, { person: { ...people.ann, id: member } }), 400, 'invalid_request');
    for (const route of [API_ROUTES.endOfficeSessions, API_ROUTES.confirmOfficeSessions])
      await refused(t.send(route.method, route.path, t.account.apiKey, { personId: member }), 400, 'invalid_request');
    // Everything that only looks a little like it is an ordinary id of that software.
    for (const id of ['mem_1', 'MEM_' + 'a1'.repeat(13), member + '0', 'member'])
      expect((await t.send('POST', '/v1/office-sessions', t.account.apiKey, { person: { ...people.ann, id } })).status, id).toBe(201);
  } finally { await t.close(); }
}, 30_000);

test.skipIf(!databaseUrl)('a session is refused when its key is missing or it is not clear where it comes from', async () => {
  const t = await officeFixture(), admin = new pg.Client({ connectionString: t.f.db.adminUrl });
  await admin.connect();
  try {
    const user = await t.open(), unused = await t.link(people.bob);
    await user.ok('openOffice');
    const ended = async () => { await refused(user.call('openOffice'), 401, 'office_session_ended'); await refused(t.start(unused.code), 401, 'office_session_ended'); };
    const sessions = (await admin.query('SELECT id,data FROM esign.office_sessions')).rows, key = (await admin.query('SELECT * FROM esign.keys')).rows;
    const restore = async () => {
      for (const { id, data } of sessions) await admin.query('UPDATE esign.office_sessions SET data=$2 WHERE id=$1', [id, data]);
      for (const row of key) await admin.query('INSERT INTO esign.keys VALUES($1,$2,$3) ON CONFLICT(account_id,id) DO UPDATE SET data=excluded.data', [row.account_id, row.id, row.data]);
      await user.ok('openOffice');
    };
    for (const change of ['DELETE FROM esign.keys', "UPDATE esign.keys SET data=data-'revokedAt'", "UPDATE esign.keys SET data=data-'expiresAt'",
      "UPDATE esign.office_sessions SET data=data-'apiKeyId'", "UPDATE esign.office_sessions SET data=data||'{\"apiKeyId\":null}'", `UPDATE esign.office_sessions SET data=data||'{"signInId":"sin_x"}'`,
      `UPDATE esign.office_sessions SET data=data-'apiKeyId'||'{"signInId":"sin_x"}'`]) {
      await admin.query(change);
      await ended();
      await restore();
    }
  } finally { await admin.end(); await t.close(); }
}, 30_000);
