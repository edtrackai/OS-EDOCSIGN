import pg from 'pg';
import { expect, test } from 'vitest';
import { integration, until } from '../../__tests__/integration-fixture.js';
import { createPdfEngine } from '../../pdf/index.js';
import { createLookService } from '../index.js';
import { ApiScopeSchema, EsignError, SENDER_CONFIRMATION } from '../../contract/index.js';
import { createClient, signFromLink } from '../../../examples/outside-client/client.mjs';
import { databaseUrl } from '../../store/__tests__/database.js';
import { migrate } from '../../store/index.js';
import { drawPng } from '../../pdf/png-fixtures.js';

const picture = (shade: number) => drawPng(40, 20, (x, y) => [shade, x * 6, y * 9, 255]);
const tokenOf = (link: string) => new URLSearchParams(new URL(link).hash.slice(1)).get('t')!;

async function setting() {
  const f = await integration(), service = await f.start();
  const admin = new pg.Client({ connectionString: f.db.adminUrl });
  await admin.connect();
  const get = (path: string, token: string) => fetch(f.config.baseUrl + path, { headers: { authorization: 'Bearer ' + token } });
  const view = async (path: string, token: string): Promise<any> => { const response = await get(path, token); expect(response.status).toBe(200); return response.json(); };
  const logo = async (path: string, token: string) => { const response = await get(path, token); return response.status === 200 ? Buffer.from(await response.arrayBuffer()) : response.status; };
  const kept = async (accountId: string) => (await admin.query('SELECT logo FROM esign.looks WHERE account_id=$1', [accountId])).rows[0]?.logo as Buffer;
  return { f, service, admin, get, view, logo, kept, async close() { await admin.end(); await f.close(); } };
}

test.skipIf(!databaseUrl)('only a key with the permission for the look reads or changes the language of a customer', async () => {
  const t = await setting();
  try {
    const account = await t.service.keys.createAccount('Example');
    for (const scope of ApiScopeSchema.options) {
      const { plaintext } = await t.service.keys.createKey({ accountId: account.id, label: scope, scopes: [scope], expiresAt: null });
      const call = async (method: string) => (await fetch(t.f.config.baseUrl + '/v1/account/language', { method, headers: { authorization: 'Bearer ' + plaintext, 'content-type': 'application/json' }, ...(method === 'PUT' ? { body: '{"language":"en-GB"}' } : {}) })).status;
      expect([scope, await call('GET'), await call('PUT')]).toEqual([scope, ...Array<number>(2).fill(scope === 'look:manage' ? 200 : 403)]);
    }
  } finally { await t.close(); }
}, 30_000);

test.skipIf(!databaseUrl)('each customer of a product has a look of its own, and nobody can get that of another', async () => {
  const t = await setting();
  try {
    async function product(name: string) {
      const account = await t.service.keys.createAccount(name);
      const { plaintext } = await t.service.keys.createKey({ accountId: account.id, label: name, scopes: ['accounts:manage', 'look:manage', 'documents:write', 'requests:write', 'sessions:create'], expiresAt: null });
      return (account?: string) => createClient({ baseUrl: t.f.config.baseUrl, apiKey: plaintext, ...(account ? { account } : {}) });
    }
    const one = await product('One'), two = await product('Two'), single = await t.f.account(t.service);
    const sides = [];
    for (const [n, [client, reference]] of ([[one, 'customer-1'], [one, 'customer-2'], [two, 'customer-1']] as const).entries()) {
      const { id } = await client().saveAccount(reference, 'Customer ' + n);
      sides.push({ id, client: client(reference), n });
    }
    sides.push({ id: single.accountId, client: single.client, n: 3 });
    for (const { client, n } of sides) { await client.saveLogo(picture(50 + n)); await client.saveLook('#1234' + (50 + n)); }
    const pictures = await Promise.all(sides.map(side => t.kept(side.id)));
    expect(new Set(pictures.map(each => each.toString('hex'))).size).toBe(4);
    const links = [];
    for (const { client, n } of sides) {
      const email = 'looks-' + n + '@example.com', document = await client.uploadPdf(t.f.bytes, 'a.pdf');
      const input = { documentId: document.id, title: 'Title', senderName: 'Sender', signers: [{ key: 'one', name: 'Signer', email, order: 1 }], senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true as const, confirmedBy: 'Sender' } };
      const request = await client.createRequest({ ...input, send: true });
      links.push({ id: request.id, token: tokenOf(await until(() => t.f.mailbox(email))) });
      const office = await client.createOfficeLink({ id: 'ann', name: 'Ann' });
      const session = await (await fetch(t.f.config.baseUrl + '/office/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: new URLSearchParams(new URL(office.url).hash.slice(1)).get('c') }) })).json() as { token: string; view: { look: unknown } };
      expect(session.view.look).toMatchObject({ colours: { button: '#1234' + (50 + n) }, logo: { width: 40, height: 20 } });
      expect((await t.logo('/office/logo', session.token) as Buffer).equals(pictures[n]!)).toBe(true);
    }
    for (const [i, own] of links.entries()) for (const [j, other] of links.entries()) {
      const answer = await t.logo(`/link/sign/${other.id}/logo`, own.token);
      if (i === j) { expect((answer as Buffer).equals(pictures[i]!)).toBe(true); expect((await t.view('/link/sign/' + own.id, own.token)).look.colours.button).toBe('#1234' + (50 + i)); }
      else expect(answer).toBe(404);
    }
    // Taking one away leaves the others.
    await sides[0]!.client.deleteLogo(); await sides[0]!.client.saveLook(null);
    expect(await t.logo(`/link/sign/${links[0]!.id}/logo`, links[0]!.token)).toBe(404);
    expect(await t.view('/link/sign/' + links[0]!.id, links[0]!.token)).not.toHaveProperty('look');
    expect((await t.kept(sides[1]!.id)).equals(pictures[1]!)).toBe(true);
    expect(await sides[1]!.client.getLook()).toMatchObject({ accentColor: '#123451', logo: { width: 40, height: 20 } });
  } finally { await t.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a page shows the logo after signing too, and asking for it writes nothing down', async () => {
  const t = await setting();
  try {
    const { client, accountId } = await t.f.account(t.service);
    await client.saveLogo(picture(1));
    const request = await t.f.request(client, 'after@example.com'), link = await until(() => t.f.mailbox('after@example.com')), token = tokenOf(link);
    const state = async () => (await t.admin.query('SELECT (SELECT data FROM esign.requests WHERE id=$1) AS request,(SELECT count(*)::int FROM esign.evidence WHERE request_id=$1) AS events', [request.id])).rows[0];
    const before = await state();
    const path = `/link/sign/${request.id}/logo`, response = await t.get(path, token);
    expect(Object.fromEntries(['content-type', 'cache-control', 'x-content-type-options', 'cross-origin-resource-policy'].map(name => [name, response.headers.get(name)])))
      .toEqual({ 'content-type': 'image/png', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin' });
    expect(Buffer.from(await response.arrayBuffer()).equals(await t.kept(accountId))).toBe(true);
    expect(await state()).toEqual(before);
    // However many logos were asked for, the signer can open and sign.
    await t.admin.query("UPDATE esign.rate_limits SET hits=120 WHERE id LIKE 'link-logo:%'");
    expect(await t.logo(path, token)).toBe(429);
    expect((await t.view('/link/sign/' + request.id, token)).signerName).toBe('Signer');
    expect((await t.admin.query("SELECT hits FROM esign.rate_limits WHERE id LIKE 'link-pair:%'")).rows).toEqual([{ hits: 1 }]);
    await t.admin.query('DELETE FROM esign.rate_limits');
    // A link of another kind, or one that was replaced, gets nothing.
    expect(await t.logo(`/link/files/${request.id}/logo`, token)).toBe(404);
    expect(await t.logo(`/link/place/${request.id}/logo`, token)).toBe(404);
    await signFromLink(link);
    await until(async () => (await client.getRequest(request.id)).status === 'completed' || undefined);
    expect((await t.view(`/link/sign/${request.id}/outcome`, token)).look).toEqual({ logo: { width: 40, height: 20 } });
    expect(Buffer.isBuffer(await t.logo(path, token))).toBe(true);
    const files = await until(() => t.f.mail.find(mail => mail.text.includes('/files/'))?.text.match(/http:\S+\/files\/\S+/)?.[0]);
    expect((await t.view(`/link/files/${request.id}`, tokenOf(files))).look.logo).toEqual({ width: 40, height: 20 });
    expect(Buffer.isBuffer(await t.logo(`/link/files/${request.id}/logo`, tokenOf(files)))).toBe(true);
  } finally { await t.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('signing goes on when the look cannot be read at all', async () => {
  const t = await setting();
  try {
    const { client } = await t.f.account(t.service);
    await client.saveLogo(picture(1)); await client.saveLook('#a04000');
    await t.admin.query('REVOKE ALL ON esign.looks FROM ' + t.f.db.role);
    const request = await t.f.request(client, 'broken@example.com'), link = await until(() => t.f.mailbox('broken@example.com')), token = tokenOf(link);
    expect(await t.view('/link/sign/' + request.id, token)).not.toHaveProperty('look');
    await signFromLink(link);
    await until(async () => (await client.getRequest(request.id)).status === 'completed' || undefined);
    const files = await until(() => t.f.mail.find(mail => mail.text.includes('/files/'))?.text.match(/http:\S+\/files\/\S+/)?.[0]);
    expect((await t.view(`/link/files/${request.id}`, tokenOf(files))).files).toHaveLength(3);
    const office = await client.createOfficeLink({ id: 'ann', name: 'Ann' });
    expect((await fetch(t.f.config.baseUrl + '/office/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: new URLSearchParams(new URL(office.url).hash.slice(1)).get('c') }) })).status).toBe(201);
    expect(t.f.logs.some(line => line.includes('look_unavailable'))).toBe(true);
  } finally { await t.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('takes only a small PNG, and only from a key that still works', async () => {
  const t = await setting();
  try {
    const { accountId } = await t.f.account(t.service);
    const key = await t.service.keys.createKey({ accountId, label: 'Look', scopes: ['look:manage'], expiresAt: null });
    const put = async (body: Uint8Array | string, type = 'image/png', headers: Record<string, string> = {}) => {
      const response = await fetch(t.f.config.baseUrl + '/v1/account/look/logo', { method: 'PUT', headers: { authorization: 'Bearer ' + key.plaintext, 'content-type': type, ...headers }, body: typeof body === 'string' ? body : Buffer.from(body) });
      return [response.status, await response.json()] as [number, any];
    };
    const start = Date.now(), { changedAt, ...first } = (await put(picture(1)))[1];
    expect(first).toEqual({ accentColor: null, logo: { width: 40, height: 20 }, changedByApiKeyId: key.apiKeyId });
    expect(Math.abs(Date.parse(changedAt) - start)).toBeLessThan(60_000);
    const before = await t.kept(accountId);
    for (const [body, type, path, headers] of [[picture(2), 'image/jpeg', 'Content-Type'], ['<svg/>', 'image/svg+xml', 'Content-Type'], ['<svg/>', 'image/png', 'logo'], [Buffer.alloc(200_001), 'image/png', 'logo'], [Buffer.alloc(0), 'image/png', 'logo'],
      [drawPng(601, 2, () => [0, 0, 0, 255]), 'image/png', 'logo'], [picture(2), 'image/png', 'Content-Encoding', { 'content-encoding': 'gzip' }]] as [Uint8Array | string, string, string, Record<string, string>?][]) {
      const [status, answer] = await put(body, type, headers);
      expect([status, answer.error.code, answer.error.issues[0].path]).toEqual([400, 'invalid_request', path]);
    }
    for (const accentColor of ['red', '#fff', '#12345g', 'url(x)', '#174a80;', 1, undefined]) {
      const response = await fetch(t.f.config.baseUrl + '/v1/account/look', { method: 'PUT', headers: { authorization: 'Bearer ' + key.plaintext, 'content-type': 'application/json' }, body: JSON.stringify({ accentColor }) });
      expect(response.status, String(accentColor)).toBe(400);
    }
    // Somebody takes the key away while the picture is being read.
    const looks = createLookService({ store: t.service.store, pdf: createPdfEngine(), logger: { info() {}, warn() {}, error() {} } });
    await expect(looks.setLogo({ accountId, apiKeyId: key.apiKeyId, scopes: ['look:manage'] }, picture(3), async () => { throw new EsignError('unauthorized'); })).rejects.toMatchObject({ code: 'unauthorized' });
    expect((await t.kept(accountId)).equals(before)).toBe(true);
  } finally { await t.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('migrating again keeps every look, and adds the table where it is missing', async () => {
  const t = await setting();
  try {
    const { client, accountId } = await t.f.account(t.service);
    const own = await client.saveLogo(picture(1)), later = await client.saveLook('#174A80');
    expect(later.changedByApiKeyId).toBe(own.changedByApiKeyId);
    expect(Date.parse(later.changedAt!)).toBeGreaterThan(Date.parse(own.changedAt!));
    // Another key that takes the logo away is the last one then.
    const second = await t.service.keys.createKey({ accountId, label: 'Second', scopes: ['look:manage'], expiresAt: null });
    await createClient({ baseUrl: t.f.config.baseUrl, apiKey: second.plaintext }).deleteLogo();
    expect(await client.getLook()).toMatchObject({ logo: null, changedByApiKeyId: second.apiKeyId });
    await client.saveLogo(picture(1));
    const look = await client.getLook(), before = await t.kept(accountId);
    // As the guide says: nothing else uses the database while it changes.
    await t.f.stop(t.service); await migrate(t.admin, t.f.db.role); const again = await t.f.start();
    expect(look).toMatchObject({ accentColor: '#174a80', logo: { width: 40, height: 20 } });
    expect(await client.getLook()).toEqual(look);
    expect((await t.kept(accountId)).equals(before)).toBe(true);
    await t.f.stop(again); await t.admin.query('DROP TABLE esign.looks');
    await migrate(t.admin, t.f.db.role); await t.f.start();
    expect(await client.getLook()).toEqual({ accentColor: null, logo: null, changedAt: null, changedByApiKeyId: null });
  } finally { await t.close(); }
}, 60_000);
