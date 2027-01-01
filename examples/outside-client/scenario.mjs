import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createClient, sha256, signFromLink, verifyWebhook } from './client.mjs';

/**
 * Run against a fresh service and two provisioned accounts. The fixture supplies
 * captured mail and webhook deliveries, with the production URL checks in place.
 */
export async function signingScenario({ baseUrl, apiKey, otherApiKey, pdf, mailbox, deliveries, webhookUrl }) {
  const client = createClient({ baseUrl, apiKey });
  const other = createClient({ baseUrl, apiKey: otherApiKey });
  const types = ['request.sent', 'request.viewed', 'request.signer_signed', 'request.completed'];
  const endpoint = await client.addWebhook(webhookUrl, types);
  const document = await client.uploadPdf(pdf, 'example.pdf');
  assert.equal(document.sha256, sha256(pdf));
  const request = await client.createRequest({
    documentId: document.id, title: 'Test document', senderName: 'Sender',
    signers: [
      { key: 'first', name: 'First signer', email: 'first@example.com', order: 1 },
      { key: 'second', name: 'Second signer', email: 'second@example.com', order: 2 },
    ],
    senderConfirmation: { version: '2026-12-31.v1', accepted: true, confirmedBy: 'Sender' },
  });
  async function until(read, predicate) {
    for (let i = 0; i < 100; i++) {
      const value = await read();
      if (predicate(value)) return value;
      await delay(100);
    }
    throw new Error('Timed out waiting for service');
  }
  const firstLink = await until(() => mailbox('first@example.com'), Boolean);
  assert.equal(await mailbox('second@example.com'), undefined);
  assert.equal((await signFromLink(firstLink)).documentSha256, document.presentedSha256);
  const secondLink = await until(() => mailbox('second@example.com'), Boolean);
  assert.equal((await signFromLink(secondLink)).documentSha256, document.presentedSha256);
  const completed = await until(() => client.getRequest(request.id), value => value.status === 'completed');
  assert.deepEqual(completed.signers.map(signer => signer.status), ['signed', 'signed']);
  for (const file of ['original', 'presented', 'sealed', 'certificate', 'proof']) {
    assert.equal(sha256(await client.download(request.id, file)), completed.hashes[file]);
    await assert.rejects(other.download(request.id, file), { status: 404, code: 'not_found' });
  }
  await assert.rejects(other.getDocument(document.id), { status: 404, code: 'not_found' });
  await assert.rejects(other.getRequest(request.id), { status: 404, code: 'not_found' });
  await assert.rejects(other.evidence(request.id), { status: 404, code: 'not_found' });
  assert.ok(!(await other.listRequests()).data.some(item => item.id === request.id));

  const events = await until(async () => {
    const received = await deliveries();
    return [...new Map(received.map(delivery => {
      const event = verifyWebhook({ secret: endpoint.secret, ...delivery });
      assert.equal(event.data.requestId, request.id);
      return [event.id, event];
    })).values()];
  }, value => value.some(event => event.type === 'request.completed') &&
    value.filter(event => event.type === 'request.signer_signed').length === 2 &&
    value.filter(event => event.type === 'request.viewed').length === 2);
  assert.equal(events.filter(event => event.type === 'request.sent').length, 1);
  assert.deepEqual(new Set(events.filter(event => event.type === 'request.signer_signed').map(event => event.data.signerId)),
    new Set(completed.signers.map(signer => signer.id)));
  return completed;
}
