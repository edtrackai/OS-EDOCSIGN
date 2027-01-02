import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { databaseUrl } from '../store/__tests__/database.js';
import { EvidenceEventSchema } from '../contract/index.js';
import { words } from '../office/__tests__/fixture.js';
import { signFromLink } from '../../examples/outside-client/client.mjs';
import { integration, until } from './integration-fixture.js';

it.skipIf(!databaseUrl)('the service sends a whole batch by itself, and no signer learns how many others there are', async () => {
  const f = await integration();
  try {
    const service = await f.start(), { client, apiKey, accountId } = await f.account(service);
    const key = (await service.store.system.findApiKeyByHash(createHash('sha256').update(apiKey).digest('hex')))!, caller = { accountId, apiKeyId: key.id, scopes: [] };
    const document = await client.uploadPdf(f.bytes, 'Letter.pdf');
    const template = await client.createTemplate({ name: 'Letter', documentId: document.id, title: 'Yearly letter', roles: [{ key: 'tenant', label: 'Tenant', order: 1 }, { key: 'landlord', label: 'Landlord', order: 2 }],
      placement: { mode: 'fields', fields: ['tenant', 'landlord'].map((signer, n) => ({ signer, type: 'signature' as const, page: 1, x: 50 + n * 200, y: 700, width: 150, height: 40 })) },
      blanks: [{ key: 'rent', label: 'Rent', kind: 'money', symbol: '£', required: true, size: 11, boxes: [{ page: 1, x: 50, y: 100, width: 200, height: 20 }] }] });
    const send = async (count: number, name: string) => {
      const rows = Array.from({ length: count }, (_, n) => ({ people: [{ role: 'tenant', name: 'Tenant', email: `${name}${n}@example.com` }, { role: 'landlord', name: 'Lena', email: `lena-${name}${n}@example.com` }], values: { rent: 950 + n + '.00' } }));
      const { batch } = await service.batches.prepare(caller, { template: { id: template.id }, senderName: 'Example Lettings', rows });
      await service.batches.confirm(caller, batch!.id, { contentSha256: batch!.contentSha256, confirmedBy: 'Olga Office' }, { ip: '192.0.2.7', userAgent: 'Office browser' });
      await until(async () => (await service.batches.get(caller, batch!.id)).batch.state === 'finished' || undefined);
      return batch!.id;
    };
    /** Both people sign. Gives back every text that they could see on the way, and the certificate. */
    const finish = async (name: string) => {
      const seen: string[] = [];
      let requestId = '';
      for (const who of [name, 'lena-' + name]) {
        const link = await until(() => f.mailbox(who + '@example.com')), url = new URL(link), headers = { authorization: 'Bearer ' + url.hash.slice(3) };
        requestId = url.pathname.split('/').pop()!;
        seen.push(await (await fetch(f.config.baseUrl + '/link' + url.pathname, { headers })).text());
        await signFromLink(link);
        seen.push(await (await fetch(f.config.baseUrl + '/link' + url.pathname + '/outcome', { headers })).text());
      }
      const files = new URL(await until(() => f.mail.find(message => message.to.email === name + '@example.com' && message.text.includes('/files/'))?.text.match(/http:\/\/localhost:\d+\/files\/[^\s]+/)?.[0]));
      const headers = { authorization: 'Bearer ' + files.hash.slice(3) }, read = async (tail = '') => new Uint8Array(await (await fetch(f.config.baseUrl + '/link' + files.pathname + tail, { headers })).arrayBuffer());
      seen.push(Buffer.from(await read()).toString());
      const proof = JSON.parse(Buffer.from(await read('/proof')).toString()) as { payload: string };
      seen.push(JSON.stringify(proof), Buffer.from(proof.payload, 'base64url').toString());
      const certificate = (await words(await read('/certificate'))).replace(/\s+/g, ' ');
      seen.push(certificate, await words(await read('/sealed')));
      return { requestId, seen, certificate };
    };
    const id = await send(3, 'tenant'), { requestId, seen, certificate } = await finish('tenant1');
    for (const text of [...seen, ...f.mail.map(message => JSON.stringify({ ...message, logo: undefined }))]) {
      expect(text.length).toBeGreaterThan(20);
      expect(text).not.toContain(id);
      expect(text).not.toMatch(/batch|"rows?"|\b2 of 3\b|\b3 documents\b/i);
    }
    expect(certificate).toContain('Sent together with other documents, by one confirmation of the sender.');
    expect(certificate).toContain('I confirm that these documents are not deeds');
    expect(certificate).toContain('Olga Office');
    // The sender's own evidence has it.
    const evidence = (await client.evidence(requestId)).map(event => EvidenceEventSchema.parse(event));
    expect(evidence.filter(event => event.batch).map(({ type, batch }) => [type, batch])).toEqual(['created', 'sent'].map(type => [type, { id, row: 2, rows: 3, confirmedAt: expect.any(String) }]));
    expect(certificate).toContain(`Time of acceptance: ${evidence.find(event => event.batch)!.batch!.confirmedAt} UTC`);
    // One document alone was not sent together with others.
    await send(1, 'alone');
    expect((await finish('alone0')).certificate).not.toContain('Sent together');
  } finally { await f.close(); }
}, 120_000);
