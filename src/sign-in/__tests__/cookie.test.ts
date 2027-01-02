import { request } from 'node:http';
import { expect, test } from 'vitest';
import pg from 'pg';
import { SIGN_IN_ROUTES } from '../../contract/index.js';
import { integration, until } from '../../__tests__/integration-fixture.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { softDevice } from './device.js';
import { server } from './fixture.js';

const email = 'ada@example.com';
/** As it is on the line: `fetch` of Node leaves some of these headers out. */
const send = (port: number, method: string, path: string, headers: Record<string, string> = {}, body?: unknown) => new Promise<{ status: number; headers: Record<string, any>; text: string; json: any }>((resolve, reject) => {
  const call = request({ host: '127.0.0.1', port, method, path, headers: { host: 'localhost', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers } }, response => {
    let text = '';
    response.on('data', chunk => { text += chunk; }).on('end', () => resolve({ status: response.statusCode!, headers: response.headers, text, json: text.startsWith('{') ? JSON.parse(text) : null }));
  });
  call.on('error', reject).end(body === undefined ? undefined : JSON.stringify(body));
});

async function setup(overrides: NodeJS.ProcessEnv = {}) {
  const f = await integration({ SIGN_IN: 'email', ...overrides }), service = await f.start(), port = f.config.port, { accountId } = await f.account(service);
  const { memberId } = await service.members.add(accountId, { name: 'Ada', email, role: 'sender' }, server);
  const own = { 'sec-fetch-site': 'same-origin' };
  const post = (path: string, body: unknown = {}, headers: Record<string, string> = {}) => send(port, 'POST', path, { ...own, ...headers }, body);
  const code = async () => { const before = f.mail.length; await post('/sign-in/code', { email }); return /^[0-9A-Z]{5}-[0-9A-Z]{5}$/m.exec((await until(() => f.mail[before])).text)![0]; };
  const enter = async () => (await post('/sign-in/enter', { email, code: await code() })).headers['set-cookie'][0].split(';')[0] as string;
  return { f, service, port, accountId, memberId, post, code, enter, get: (path: string, headers: Record<string, string> = {}) => send(port, 'GET', path, headers) };
}

test.skipIf(!databaseUrl)('the cookie opens the screens from our own page only, works nowhere else, and is worth nothing after signing out', async () => {
  const t = await setup();
  try {
    const entered = await t.post('/sign-in/enter', { email, code: await t.code() });
    expect([entered.status, entered.json]).toEqual([200, { stage: 'signed_in' }]);
    expect(entered.headers['set-cookie']).toEqual([expect.stringMatching(/^osedocsign-sign-in=sit_[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict$/)]);
    const cookie = entered.headers['set-cookie'][0].split(';')[0];
    const opened = await t.post('/sign-in/open', {}, { cookie });
    expect(opened).toMatchObject({ status: 201, json: { token: expect.stringMatching(/^ost_/), view: { accountName: 'Test account', role: 'sender', person: { id: t.memberId, name: 'Ada', email } } } });
    expect(opened.headers['set-cookie']).toBeUndefined();
    const withToken = (token: string, more: Record<string, string> = {}) => t.get('/office/session', { authorization: 'Bearer ' + token, ...more });
    expect((await withToken(opened.json.token)).status).toBe(200);
    // The office screens never look at the cookie, and never take what is in it.
    for (const headers of [{ cookie }, { authorization: 'Bearer ' + cookie.split('=')[1] }] as Record<string, string>[]) expect((await t.get('/office/session', headers)).json.error.code).toBe('office_session_ended');
    expect((await t.post('/office/session', { code: cookie.split('=')[1] }, { cookie })).status).toBe(400);
    // Another website, a neighbour under the same domain, a form, and a program that says nothing.
    for (const { path } of Object.values(SIGN_IN_ROUTES)) for (const headers of [{ 'sec-fetch-site': 'same-site', origin: 'http://app.localhost' }, { 'sec-fetch-site': 'cross-site' }, { 'content-type': 'application/x-www-form-urlencoded' }, { 'content-type': 'text/plain' }] as Record<string, string>[])
      expect((await t.post(path, {}, { cookie, ...headers })).status, path + JSON.stringify(headers)).toBe(400);
    for (const headers of [{}, { origin: 'http://app.localhost' }] as Record<string, string>[]) expect((await send(t.port, 'POST', '/sign-in/open', { cookie, ...headers }, {})).status).toBe(400);
    expect((await send(t.port, 'POST', '/sign-in/open', { cookie, origin: t.f.config.baseUrl }, {})).status).toBe(201);
    expect((await t.get('/sign-in/open', { cookie, 'sec-fetch-site': 'same-origin' })).status).toBe(404);
    // Somebody who sets a second one gets nowhere with it.
    for (const wrong of ['', 'osedocsign-sign-in=', 'osedocsign-sign-in=sit_' + 'a'.repeat(43), cookie + '; ' + cookie, cookie.slice(0, -1), 'x' + cookie]) expect((await t.post('/sign-in/open', {}, { cookie: wrong })).status, wrong).toBe(401);
    // A page that asks all the time is stopped, and nobody else with it.
    const other = await t.enter(), otherOpens = async () => (await t.post('/sign-in/open', {}, { cookie: other })).status, tries = [];
    for (let n = 0; n < 60; n++) tries.push(await otherOpens());
    expect([new Set(tries), await otherOpens()]).toEqual([new Set([201]), 429]);
    // A page that is loaded again goes on, with a token of its own.
    const again = await t.post('/sign-in/open', {}, { cookie: 'other=1; ' + cookie });
    expect(again.json.token).not.toBe(opened.json.token);
    const out = await t.post('/sign-in/out', {}, { cookie });
    expect([out.status, out.headers['set-cookie']]).toEqual([204, ['osedocsign-sign-in=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0']]);
    expect((await t.post('/sign-in/open', {}, { cookie })).status).toBe(401);
    for (const { json } of [opened, again]) expect((await withToken(json.token)).status).toBe(401);
    expect((await t.post('/sign-in/out')).status).toBe(204);
  } finally { await t.f.close(); }
}, 30_000);

test.skipIf(!databaseUrl)('one browser has one sign-in: whoever signs in next ends the one before, and after signing out none is left', async () => {
  const t = await setup();
  try {
    const person = async (address: string, cookie = '') => {
      const before = t.f.mail.length;
      await t.post('/sign-in/code', { email: address });
      const code = /^[0-9A-Z]{5}-[0-9A-Z]{5}$/m.exec((await until(() => t.f.mail[before])).text)![0];
      // A wrong code ends nothing.
      expect((await t.post('/sign-in/enter', { email: address, code: 'AAAAA-AAAAA' }, { cookie })).status).toBe(401);
      if (cookie) expect((await t.post('/sign-in/open', {}, { cookie })).status).toBe(201);
      const entered = await t.post('/sign-in/enter', { email: address, code }, { cookie });
      expect(entered.status).toBe(200);
      const next = entered.headers['set-cookie'][0].split(';')[0] as string, opened = (await t.post('/sign-in/open', {}, { cookie: next })).json;
      return { cookie: next, opened, page: async () => (await t.get('/office/session', { authorization: 'Bearer ' + opened.token })).status };
    };
    const over = async (old: Awaited<ReturnType<typeof person>>) => expect([(await t.post('/sign-in/open', {}, { cookie: old.cookie })).status, await old.page()]).toEqual([401, 401]);
    // Somebody of the same company, of another one, and the same person again.
    await t.service.members.add(t.accountId, { name: 'Bob', email: 'bob@example.com', role: 'sender' }, server);
    const { id: elsewhere } = await t.service.keys.createAccount('Other Ltd');
    await t.service.members.add(elsewhere, { name: 'Cy', email: 'cy@example.com', role: 'sender' }, server);
    const ada = await person(email), phone = await person(email), bob = await person('bob@example.com', ada.cookie);
    await over(ada);
    const cy = await person('cy@example.com', bob.cookie);
    await over(bob);
    const again = await person('cy@example.com', cy.cookie);
    await over(cy);
    // Her other device has a cookie of its own.
    expect(await phone.page()).toBe(200);
    // The page of Ada is still open in a tab, and somebody signs out there. The browser sends the cookie that it has now.
    const out = await t.post('/sign-in/out', {}, { cookie: again.cookie });
    expect([out.status, out.headers['set-cookie']]).toEqual([204, [expect.stringContaining('Max-Age=0')]]);
    for (const old of [ada, bob, cy, again]) await over(old);
    // With a device.
    const { memberId, setupCode } = await t.service.members.add(t.accountId, { name: 'Mia', email: 'mia@example.com', role: 'manager' }, server), before = t.f.mail.length, device = softDevice(t.f.config.baseUrl);
    await t.post('/sign-in/code', { email: 'mia@example.com' });
    const code = /^[0-9A-Z]{5}-[0-9A-Z]{5}$/m.exec((await until(() => t.f.mail[before])).text)![0];
    const halfway = (await t.post('/sign-in/enter', { email: 'mia@example.com', code }, { cookie: phone.cookie })).headers['set-cookie'][0].split(';')[0];
    await over(phone);
    const options = (await t.post('/sign-in/device/start', { setupCode }, { cookie: halfway })).json;
    const first = (await t.post('/sign-in/device', { setupCode, credential: device.create(options) }, { cookie: halfway })).headers['set-cookie'][0].split(';')[0];
    expect((await t.post('/sign-in/open', {}, { cookie: halfway })).status).toBe(401);
    const last = await person(email, first);
    expect((await t.post('/sign-in/open', {}, { cookie: first })).status).toBe(401);
    const asked = await t.post('/sign-in/with-device/start'), credential = device.get(asked.json), browser = asked.headers['set-cookie'][0].split(';')[0];
    expect((await t.post('/sign-in/with-device', { credential }, { cookie: browser + '; ' + last.cookie })).status).toBe(200);
    await over(last);
    expect(memberId).toMatch(/^mem_/);
  } finally { await t.f.close(); }
}, 30_000);

test.skipIf(!databaseUrl)('a wrong code, a used one and an unknown address get the same answer, and a right code always gets through', async () => {
  const t = await setup(), admin = new pg.Client({ connectionString: t.f.db.adminUrl });
  await admin.connect();
  try {
    const used = await t.code();
    expect((await t.post('/sign-in/enter', { email, code: used })).status).toBe(200);
    const answers = [];
    for (const body of [{ email, code: used }, { email, code: 'AAAAA-AAAAA' }, { email: 'nobody@example.com', code: 'AAAAA-AAAAA' }, { email: 'x', code: 'x' }]) {
      const { status, text, headers } = await t.post('/sign-in/enter', body);
      expect(headers['set-cookie']).toBeUndefined();
      answers.push([status, text.replace(/"requestId":"[^"]+"/, '')]);
    }
    expect(new Set(answers.map(answer => JSON.stringify(answer))).size).toBe(1);
    expect(answers[0]![0]).toBe(401);
    expect(answers[0]![1]).toContain('This code does not work for this address.');
    // Somebody in the same building used up every refused attempt of this minute.
    await admin.query("UPDATE esign.rate_limits SET hits=1200,started=now()");
    expect((await t.post('/sign-in/enter', { email, code: 'AAAAA-AAAAA' })).status).toBe(429);
    await admin.query("DELETE FROM esign.rate_limits WHERE id LIKE 'sign-in-ask%'");
    const cookie = await t.enter();
    expect((await t.post('/sign-in/open', {}, { cookie })).status).toBe(201);
  } finally { await admin.end(); await t.f.close(); }
}, 30_000);

test.skipIf(!databaseUrl)('the page is never shown inside another one, and over https the cookie belongs to this host alone', async () => {
  const t = await setup({ BASE_URL: 'https://signing.example.com', TRUST_PROXY: '1', OFFICE_FRAME_ORIGINS: 'https://app.example.com' });
  try {
    const page = await t.get('/'), office = await t.get('/office');
    expect(page).toMatchObject({ status: 200, headers: { 'x-frame-options': 'DENY', 'content-security-policy': expect.stringContaining("frame-ancestors 'none'"), 'cache-control': 'no-store' } });
    expect(page.headers['set-cookie']).toBeUndefined();
    // The page for other software still can be, and is the same file as before.
    expect(office.headers['content-security-policy']).toContain('frame-ancestors https://app.example.com');
    expect(office.text).not.toContain('sign-in');
    const entered = await t.post('/sign-in/enter', { email, code: await t.code() });
    expect(entered.headers['set-cookie']).toEqual([expect.stringMatching(/^__Host-osedocsign-sign-in=sit_[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict; Secure$/)]);
    const cookie = entered.headers['set-cookie'][0].split(';')[0];
    expect((await t.post('/sign-in/open', {}, { cookie })).status).toBe(201);
    // Without the name that only this host can set, it is not ours.
    expect((await t.post('/sign-in/open', {}, { cookie: cookie.replace('__Host-', '') })).status).toBe(401);
  } finally { await t.f.close(); }
}, 30_000);

test.skipIf(!databaseUrl)('a device signs in only from the browser that got the question, and its cookie goes away with the answer', async () => {
  const t = await setup();
  try {
    const { setupCode } = await t.service.members.add(t.accountId, { name: 'Mia', email: 'mia@example.com', role: 'manager' }, server), before = t.f.mail.length;
    await t.post('/sign-in/code', { email: 'mia@example.com' });
    const code = /^[0-9A-Z]{5}-[0-9A-Z]{5}$/m.exec((await until(() => t.f.mail[before])).text)![0], device = softDevice(t.f.config.baseUrl);
    const entered = await t.post('/sign-in/enter', { email: 'mia@example.com', code }), first = entered.headers['set-cookie'][0].split(';')[0];
    expect(entered.json).toEqual({ stage: 'set_up' });
    // No screens and no token, only what there is to do.
    expect(await t.post('/sign-in/open', {}, { cookie: first })).toMatchObject({ status: 201, json: { stage: 'set_up' }, text: '{"stage":"set_up"}' });
    const options = (await t.post('/sign-in/device/start', { setupCode }, { cookie: first })).json;
    const saved = await t.post('/sign-in/device', { setupCode, credential: device.create(options) }, { cookie: first });
    expect(saved.status).toBe(201);
    expect((await t.post('/sign-in/open', {}, { cookie: first })).status).toBe(401);
    expect((await t.post('/sign-in/open', {}, { cookie: saved.headers['set-cookie'][0].split(';')[0] })).json.view.role).toBe('manager');

    const asked = await t.post('/sign-in/with-device/start'), other = await t.post('/sign-in/with-device/start');
    expect(asked.headers['set-cookie']).toEqual([expect.stringMatching(/^osedocsign-device=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=300$/)]);
    const browser = (answer: typeof asked) => answer.headers['set-cookie'][0].split(';')[0], credential = device.get(asked.json);
    for (const cookie of ['', browser(other)]) expect((await t.post('/sign-in/with-device', { credential }, { cookie })).json.error.code).toBe('device_refused');
    const inside = await t.post('/sign-in/with-device', { credential }, { cookie: browser(asked) });
    expect([inside.status, inside.text, inside.headers['set-cookie']]).toEqual([200, '{}', [expect.stringMatching(/^osedocsign-sign-in=sit_/), 'osedocsign-device=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0']]);
    expect((await t.post('/sign-in/with-device', { credential }, { cookie: browser(asked) })).status).toBe(401);
    // And to confirm: with the sign-in, and for nothing else.
    const cookie = inside.headers['set-cookie'][0].split(';')[0];
    expect((await t.post('/sign-in/confirm', { credential: device.get((await t.post('/sign-in/confirm/start', {}, { cookie })).json) }, { cookie })).status).toBe(204);
    for (const path of ['/sign-in/confirm/start', '/sign-in/device/start']) expect((await t.post(path)).json.error.code).toBe('office_session_ended');
  } finally { await t.f.close(); }
}, 30_000);
