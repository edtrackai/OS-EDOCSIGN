import { request } from 'node:http';
import { expect, test } from 'vitest';
import { PEOPLE_ROUTES, SIGN_IN_ROUTES } from '../../contract/index.js';
import { integration } from '../../__tests__/integration-fixture.js';
import { readConfig } from '../../config/index.js';
import { databaseUrl } from '../../store/__tests__/database.js';

/** As it is on the line, because `fetch` may not send every method and tidies addresses up. */
const ask = (base: string, method: string, path: string, body?: string) => new Promise<unknown>((resolve, reject) => {
  const call = request(base + path, { method, headers: { 'sec-fetch-site': 'same-origin', origin: base, cookie: '__Host-sign-in=sit_' + 'a'.repeat(43), ...(body ? { 'content-type': 'application/json' } : {}) } }, response => {
    let text = '';
    response.on('data', chunk => { text += chunk; }).on('end', () => {
      const { date: _date, 'x-request-id': _id, ...headers } = response.headers;
      resolve([response.statusCode, headers, text.replace(/"requestId":"[^"]+"/, '')]);
    });
  });
  call.on('error', reject).end(body);
});

test.skipIf(!databaseUrl)('without SIGN_IN there is no address for it: everything there answers like any unknown address', async () => {
  const f = await integration();
  try {
    await f.start();
    const base = f.config.baseUrl;
    // Nor the files of that page. The others are there, also those with a name that begins in the same way.
    const version = /\/assets\/([a-f0-9]{24})\//.exec((await fetch(base + '/assets/office.js', { redirect: 'manual' })).headers.get('location')!)![1];
    for (const folder of ['', version + '/']) {
      for (const name of ['sign-in.js', 'sign-in-routes.js', 'sign-in-device.js', 'sign-in-people.js', 'sign-in.html']) expect(await ask(base, 'GET', `/assets/${folder}${name}`), name).toEqual(await ask(base, 'GET', `/assets/${folder}nothing.js`));
      for (const name of ['sign-inputs.js', 'sign.js', 'office.js']) expect((await fetch(`${base}/assets/${folder}${name}`)).status, name).toBe(200);
    }
    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS']) {
      const body = ['POST', 'PUT'].includes(method) ? '{"email":"ada@example.com","code":"K7QPM-3MXDR"}' : undefined;
      const unknown = await ask(base, method, '/no-such-address', body);
      expect((unknown as unknown[])[0]).toBe(404);
      for (const path of ['/', '/sign-in', '/sign-in/', ...Object.values(SIGN_IN_ROUTES).map(route => route.path), '/sign-in/passkey', ...Object.values(PEOPLE_ROUTES).map(route => route.path), '/office/members'])
        expect(await ask(base, method, path, body), method + ' ' + path).toEqual(unknown);
    }
  } finally { await f.close(); }
}, 30_000);

test('SIGN_IN is email or not set, and needs a host name', () => {
  const key = (n: number) => Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 7 + n) % 256)).toString('base64');
  const read = (values: Record<string, string>) => readConfig({ DATABASE_URL: 'postgres://service@localhost/test', BASE_URL: 'https://signing.example.com', TRUST_PROXY: '1', LINK_KEY: key(1), WEBHOOK_ENCRYPTION_KEY: key(2),
    PROOF_SIGNING_KEY: key(3), SMTP_HOST: 'localhost', SMTP_FROM: 'sender@example.com', ...values }).signIn;
  expect([read({}), read({ SIGN_IN: '' }), read({ SIGN_IN: 'email' }), read({ SIGN_IN: 'email', BASE_URL: 'http://localhost:3000' })]).toEqual([false, false, true, true]);
  for (const wrong of ['true', 'Email', 'email ', 'passkey', 'off']) expect(() => read({ SIGN_IN: wrong })).toThrow('SIGN_IN must be email');
  for (const address of ['https://192.0.2.1', 'https://[2001:db8::1]', 'http://127.0.0.1:3000']) {
    expect(() => read({ SIGN_IN: 'email', BASE_URL: address })).toThrow('SIGN_IN needs a host name');
    expect(read({ BASE_URL: address })).toBe(false);
  }
});

test.skipIf(!databaseUrl)('a restored copy that holds its emails lets nobody sign in, and says so', async () => {
  const f = await integration({ SIGN_IN: 'email' });
  try {
    const service = await f.start(true, undefined, true), { accountId } = await f.account(service);
    await service.members.add(accountId, { name: 'Ada', email: 'ada@example.com', role: 'sender' }, { memberId: null, ip: null, userAgent: null });
    expect((await fetch(f.config.baseUrl + '/')).status).toBe(200);
    for (const { path } of Object.values(SIGN_IN_ROUTES)) {
      const response = await fetch(f.config.baseUrl + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: f.config.baseUrl }, body: '{"email":"ada@example.com"}' });
      expect([response.status, (await response.json() as { error: { code: string } }).error.code], path).toEqual([503, 'sign_in_closed']);
    }
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(f.mail).toEqual([]);
  } finally { await f.close(); }
}, 30_000);
