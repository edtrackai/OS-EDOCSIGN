import pg from 'pg';
import { expect, it } from 'vitest';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration, until } from './integration-fixture.js';
import { completed, confirmation, emailed, signer } from './round-two-fixture.js';
import { identity, keyPem, pem } from '../pdf-signature/__tests__/certificates.js';
import { opensslAccepts } from '../pdf-signature/__tests__/judge.js';
import { createPdfSigner } from '../pdf-signature/index.js';
import { sha256, signFromLink } from '../../examples/outside-client/client.mjs';

const root = identity('Example root', { kind: 'authority' });
const seal = identity('Example seal', { issuer: root });

it.skipIf(!databaseUrl)('signs the finished files, names the certificate in the evidence, and never logs the key', async () => {
  const key = keyPem(seal), f = await integration({ PDF_SIGNING_CERTIFICATE: pem(seal), PDF_SIGNING_KEY: key });
  try {
    const service = await f.start(), { client } = await f.account(service), request = await f.request(client);
    await signFromLink(await emailed(f, 'signer@example.com', 'sign'));
    const done = await completed(client, request.id);
    const [sealed, certificate] = await Promise.all((['sealed', 'certificate'] as const).map(file => client.download(request.id, file)));
    expect(await opensslAccepts(sealed!, root)).toBe(true);
    expect(await opensslAccepts(certificate!, root)).toBe(true);
    // The proof file covers the signed bytes.
    expect([sha256(sealed!), sha256(certificate!)]).toEqual([done.hashes.sealed, done.hashes.certificate]);
    const evidence = await client.evidence(request.id);
    expect(evidence.filter(event => 'signingCertificate' in event).map(event => [event.type, event.signingCertificate])).toEqual([['completed', createPdfSigner(f.config.pdfSigning!).certificate]]);
    await expect(client.uploadPdf(sealed!, 'again.pdf')).rejects.toMatchObject({ code: 'document_already_signed' });
    expect(f.logs.join('\n')).not.toContain(key.slice(0, 40));
  } finally { await f.close(); }
}, 50_000);

it.skipIf(!databaseUrl)('with an expired certificate nothing can be sent, and what was signed is finished after the renewal', async () => {
  const f = await integration({ PDF_SIGNING_CERTIFICATE: pem(seal), PDF_SIGNING_KEY: keyPem(seal) });
  const admin = new pg.Client({ connectionString: f.db.adminUrl });
  try {
    const old = identity('Old seal', { issuer: root, from: -20, to: -10 }), good = f.config.pdfSigning!;
    let service = await f.start();
    const { client, accountId } = await f.account(service), request = await f.request(client), link = await emailed(f, 'signer@example.com', 'sign');
    await f.stop(service); service = await f.start(false);
    await signFromLink(link);
    await f.stop(service);

    f.config.pdfSigning = { ...good, certificates: [old.certificate], signer: { key: old.key } };
    await admin.connect();
    // The last of the eight tries.
    await admin.query("UPDATE esign.jobs SET tries=7 WHERE account_id=$1 AND data->>'kind'='finalise_request'", [accountId]);
    service = await f.start();
    await until(async () => (await client.getRequest(request.id)).problem === 'completion_failed' ? true : undefined);
    const logs = f.logs.map(line => JSON.parse(line) as { message: string; cause?: { code: string } });
    expect(logs).toContainEqual(expect.objectContaining({ message: 'pdf_signing_certificate_expired', level: 'error' }));
    expect(logs).toContainEqual(expect.objectContaining({ message: 'job_failed', kind: 'finalise_request', cause: expect.objectContaining({ code: 'EPDF_CERTIFICATE_EXPIRED' }) }));

    const mails = f.mail.length;
    await expect(f.request(client, 'later@example.com')).rejects.toMatchObject({ status: 503, code: 'signing_certificate_invalid' });
    const document = await client.uploadPdf(f.bytes, 'draft.pdf');
    const draft = await client.createRequest({ documentId: document.id, title: 'Draft', senderName: 'Sender', signers: [signer('later@example.com')], send: false, senderConfirmation: confirmation });
    await expect(client.sendRequest(draft.id)).rejects.toMatchObject({ status: 503, code: 'signing_certificate_invalid' });
    expect((await client.getRequest(draft.id)).status).toBe('draft');
    expect(f.mail).toHaveLength(mails);
    await f.stop(service);

    f.config.pdfSigning = good;
    service = await f.start();
    expect(await service.store.system.retryFailedJobs()).toBe(1);
    expect((await completed(client, request.id)).problem).toBeNull();
    expect(await opensslAccepts(await client.download(request.id, 'sealed'), root)).toBe(true);
    expect((await client.sendRequest(draft.id)).status).toBe('in_progress');
  } finally { await admin.end(); await f.close(); }
}, 55_000);
