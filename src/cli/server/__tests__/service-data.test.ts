import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrl } from '../../../store/__tests__/database.js';
import { integration, until } from '../../../__tests__/integration-fixture.js';
import { createClient, signFromLink } from '../../../../examples/outside-client/client.mjs';
import { checkDatabase } from '../check.js';
import { waiting, withAdmin } from '../database.js';
import { describeProducts, endKey, makeKey, makeProduct, PRODUCT_SCOPES } from '../products.js';

let f: Awaited<ReturnType<typeof integration>>;
let service: Awaited<ReturnType<typeof f.start>>;
const environment = { ...process.env };
describe.skipIf(!databaseUrl)('a service with documents', () => {
beforeAll(async () => {
  f = await integration();
  service = await f.start();
  process.env.DATABASE_URL = f.env.DATABASE_URL;
  process.env.ADMIN_DATABASE_URL = f.db.adminUrl;
});
afterAll(async () => { process.env = environment; await f.close(); });

it('finds every kind of damage in the stored documents, and wrong keys', async () => {
  const { client, accountId } = await f.account(service);
  await service.keys.createKey({ accountId, label: 'Webhooks', scopes: ['webhooks:manage'], expiresAt: null });
  const made = await f.request(client);
  await signFromLink(await until(() => f.mailbox('signer@example.com')));
  await until(async () => (await client.getRequest(made.id)).status === 'completed' || undefined);
  const whole = await checkDatabase(f.config);
  expect(whole.problems).toEqual([]);
  expect(whole.lines[0]).toMatch(/^Checked 1 documents, 1 finished requests/);

  // Names that are refused today may be stored since earlier. They are no damage.
  const names = (name: string, title: string) => withAdmin(client => client.query(`UPDATE esign.requests SET data=jsonb_set(jsonb_set(jsonb_set(data,'{request,senderName}',to_jsonb($1::text)),'{request,title}',to_jsonb($2::text)),
    '{request,signers,0,name}',to_jsonb($1::text))`, [name, title]));
  await names('\u3164', '\u2800');
  expect((await checkDatabase(f.config)).problems).toEqual([]);
  await names('Signer', 'Test document');

  const damage = async (change: string, back: string, problem: string) => {
    await withAdmin(client => client.query(change));
    expect((await checkDatabase(f.config)).problems.join('\n')).toContain(problem);
    await withAdmin(client => client.query(back));
    expect((await checkDatabase(f.config)).problems).toEqual([]);
  };
  for (const file of ['original', 'presented', 'sealed', 'certificate']) {
    const key = file === 'original' ? "data->>'blobKey'" : `data->>'${file}BlobKey'`, table = file === 'original' || file === 'presented' ? 'documents' : 'requests';
    const where = `WHERE id=(SELECT ${key} FROM esign.${table} LIMIT 1)`;
    const flip = `UPDATE esign.blobs SET bytes=set_byte(bytes,100,get_byte(bytes,100)#1) ${where}`;
    await damage(flip, flip, `the ${file} file is missing or is not the one`);
  }
  await damage("UPDATE esign.blobs SET id='x'||id WHERE id LIKE '%.sealed'", "UPDATE esign.blobs SET id=substr(id,2) WHERE id LIKE 'x%'", 'the sealed file is missing');
  await damage("UPDATE esign.requests SET data=jsonb_set(data,'{proof}',to_jsonb((data->>'proof')||' '))", "UPDATE esign.requests SET data=jsonb_set(data,'{proof}',to_jsonb(rtrim(data->>'proof')))", 'the proof is missing or is not the one');
  const other = randomBytes(32);
  expect((await checkDatabase({ ...f.config, proofSigningKey: other })).problems.join()).toContain('not signed by a key of these settings');
  // A key that was replaced leaves every document whole, so the backup after it must still be one that can be restored.
  const replaced = await checkDatabase({ ...f.config, linkKey: other });
  expect(replaced.problems).toEqual([]);
  expect(replaced.lines[1]).toContain('LINK_KEY is not the key');
  expect(whole.lines).toHaveLength(1);

  await withAdmin(client => client.query(`INSERT INTO esign.endpoints VALUES('${accountId}','whe_x',$1)`, [{ id: 'whe_x', accountId, secretCiphertext: randomBytes(60).toString('base64') }]));
  const unreadable = await checkDatabase(f.config);
  expect(unreadable.problems).toEqual([]);
  expect(unreadable.lines[1]).toContain('whe_x: WEBHOOK_ENCRYPTION_KEY is not the key that this webhook was made with');
  await withAdmin(client => client.query("DELETE FROM esign.endpoints WHERE id='whe_x'"));
});

it('keeps work waiting while nothing may go out, and shows who would get it', async () => {
  // The emails about the document before must have left.
  await until(async () => (await waiting())[0]!.startsWith('0 emails, 0 ') || undefined);
  await f.stop(service);
  service = await f.start(false);
  const { client } = await f.account(service);
  const before = f.mail.length;
  await f.request(client, 'waiting@example.com');
  const lines = await waiting();
  expect(lines[0]).toMatch(/^1 email, 1 webhook message and 0 documents to finish are waiting\.$/);
  expect(lines[1]).toBe('  invitation to waiting@example.com: Test document');
  expect(f.mail).toHaveLength(before);

  // A reminder that is due has no job yet: only a service that may send makes one, and then it leaves at once.
  const remind = (at: string) => withAdmin(client => client.query(`UPDATE esign.requests SET data=jsonb_set(jsonb_set(data,'{remindAt}',to_jsonb($1::text)),'{signerSecrets,0,reminder}',
    jsonb_build_object('sent',0,'tries',0,'nextAt',$1::text)) WHERE data->'request'->'signers'->0->>'email'='waiting@example.com'`, [at]));
  await remind('2099-01-01T00:00:00.000Z');
  expect(await waiting()).toEqual(lines);
  await remind('2026-01-01T00:00:00.000Z');
  const due = await waiting();
  expect(due[0]).toMatch(/^Up to 2 emails, 1 webhook message /);
  expect(due.slice(1).sort()).toEqual(['  invitation to waiting@example.com: Test document', '  reminder to waiting@example.com: Test document']);
  // None goes out in the last twelve hours of a request, or after its end.
  const ends = (hours: number) => withAdmin(client => client.query(`UPDATE esign.requests SET data=jsonb_set(data,'{request,expiresAt}',to_jsonb($1::text)) WHERE data->'request'->'signers'->0->>'email'='waiting@example.com'`,
    [new Date(Date.now() + hours * 3600000).toISOString()]));
  for (const hours of [11.9, -1]) { await ends(hours); expect(await waiting()).toEqual(lines); }
  await ends(12.1);
  expect((await waiting())[0]).toMatch(/^Up to 2 emails, /);
  await ends(24 * 14);
  await withAdmin(client => client.query("UPDATE esign.requests SET data=data #- '{remindAt}' #- '{signerSecrets,0,reminder}'"));
  await f.stop(service);
  service = await f.start();
  await until(() => f.mailbox('waiting@example.com'));
});

it('makes one account for each product, and new keys that reach the same customers', async () => {
  const [first, second] = await Promise.allSettled([makeProduct('My product'), makeProduct(' my PRODUCT ')]);
  expect([first.status, second.status].sort()).toEqual(['fulfilled', 'rejected']);
  const made = (first.status === 'fulfilled' ? first : second as typeof first & { status: 'fulfilled' }).value;
  await expect(makeProduct('My product')).rejects.toThrow('new-key');
  const at = (apiKey: string) => createClient({ baseUrl: f.config.baseUrl, apiKey, account: 'customer-1' });
  await service.keys.saveCustomer((await service.keys.authenticate(made.plaintext))!, 'customer-1', 'Customer Ltd');
  await expect(at(made.plaintext).listRequests()).resolves.toBeTruthy();

  const again = await makeKey('my product');
  expect(again.account).toBe(made.account);
  await expect(at(again.plaintext).listRequests()).resolves.toBeTruthy();
  const shown = (await describeProducts()).join('\n');
  expect(shown).toMatch(new RegExp(`product {2}${made.account} {2}1 customer\\n`, 'i'));
  expect(shown).toContain(PRODUCT_SCOPES.join(','));
  // An account of a customer is not a product, and no key or hash is shown.
  expect(shown).not.toContain('Customer Ltd');
  expect(shown).not.toContain('esk_');
  expect(shown).not.toContain('keyHash');

  const replaced = await makeKey(made.account, { replace: true, scopes: 'accounts:manage,templates:read' });
  expect(replaced.ended.sort()).toEqual([made.apiKeyId, again.apiKeyId].sort());
  await expect(at(made.plaintext).listRequests()).rejects.toMatchObject({ status: 401 });
  // A later key keeps the scopes of the newest one.
  const last = await makeKey('My product');
  expect((await service.keys.authenticate(last.plaintext))!.scopes).toEqual(['accounts:manage', 'templates:read']);
  await endKey(last.apiKeyId);
  expect(await service.keys.authenticate(last.plaintext)).toBeNull();
  await expect(endKey('key_' + 'a'.repeat(26))).rejects.toThrow('no such key');
  await expect(makeKey('Customer Ltd')).rejects.toThrow('no product');
  await expect(makeProduct('Other', 'everything')).rejects.toThrow('Unknown API scope');
});
});
