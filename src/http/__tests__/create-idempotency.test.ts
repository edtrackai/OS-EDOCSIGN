import { expect, test, vi } from 'vitest';
import { SENDER_CONFIRMATION } from '../../contract/index.js';
import { fixture } from './fixture.js';

const body = {
  documentId: 'doc_' + 'a'.repeat(26), title: 'Agreement', senderName: 'Sender',
  signers: [{ key: 'one', name: 'Signer', email: 'signer@example.com' }],
  senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'Sender' },
};
const headers = { 'content-type': 'application/json', 'idempotency-key': 'create' };

test('concurrent creation returns the same committed answer to both callers', async () => {
  const f = await fixture();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  try {
    let started!: () => void;
    const entered = new Promise<void>(resolve => { started = resolve; });
    const implementation = f.signing.createRequest.getMockImplementation()!;
    f.signing.createRequest.mockImplementationOnce(async (...args) => {
      started();
      await pending;
      return implementation(...args);
    });
    const create = () => f.call('/v1/signature-requests', { method: 'POST', headers, body: JSON.stringify(body) });
    const first = create();
    await entered;
    const second = create();
    await vi.waitFor(() => expect(f.transactionAttempts()).toBe(2));
    release();
    const answers = await Promise.all([first, second]);
    expect(answers.map(response => response.status)).toEqual([201, 201]);
    const [one, two] = await Promise.all(answers.map(response => response.json()));
    expect(one).toEqual(two);
    expect(f.signing.createRequest).toHaveBeenCalledTimes(1);
    expect(f.requests.size).toBe(1);
    expect(f.records.get('account:http:create')?.response?.body).toEqual(one);
    expect(f.transactionAttempts()).toBe(2);
    expect((await create()).status).toBe(201);
    const conflict = await f.call('/v1/signature-requests', {
      method: 'POST', headers, body: JSON.stringify({ ...body, title: 'Different' }),
    });
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.code).toBe('idempotency_conflict');
  } finally { release(); await f.close(); }
});

test('response write failure rolls back both the new request and reservation', async () => {
  const f = await fixture();
  try {
    f.failFinish();
    const create = () => f.call('/v1/signature-requests', { method: 'POST', headers, body: JSON.stringify(body) });
    expect((await create()).status).toBe(500);
    expect(f.requests.size).toBe(0);
    expect(f.records.size).toBe(0);
    expect((await create()).status).toBe(201);
    expect(f.requests.size).toBe(1);
    expect(f.records.size).toBe(1);
  } finally { await f.close(); }
});

test('HTTP creation cannot collide with a webhook idempotency record', async () => {
  const f = await fixture();
  try {
    const webhookRecord = { fingerprint: 'webhook-fingerprint', response: { status: 200, body: {} } };
    f.records.set('account:create', webhookRecord);
    const response = await f.call('/v1/signature-requests', { method: 'POST', headers, body: JSON.stringify(body) });
    expect(response.status).toBe(201);
    expect(f.records.get('account:create')).toEqual(webhookRecord);
    expect(f.records.get('account:http:create')?.response?.status).toBe(201);
  } finally { await f.close(); }
});
