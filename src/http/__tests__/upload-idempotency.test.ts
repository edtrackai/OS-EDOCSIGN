import { expect, test } from 'vitest';
import { fixture, secondKey } from './fixture.js';

test('replay, mismatch, concurrent request and failure recovery', async () => {
  const f = await fixture();
  try {
    const upload = (key: string, body = 'pdf') => f.call('/v1/documents?filename=..%2Ftest.pdf', {
      method: 'POST', headers: { 'content-type': 'application/pdf', 'idempotency-key': key }, body,
    });
    let release!: () => void;
    let started!: () => void;
    const entered = new Promise<void>(resolve => { started = resolve; });
    const pending = new Promise<void>(resolve => { release = resolve; });
    f.signing.uploadDocument.mockImplementationOnce(async () => {
      started(); await pending; return { id: 'doc_' + 'a'.repeat(26) };
    });
    const first = upload('same');
    await entered;
    const concurrent = await upload('same');
    expect((await concurrent.json()).error.code).toBe('idempotency_in_progress');
    release();
    const answer = await (await first).json();
    expect(await (await upload('same')).json()).toEqual(answer);
    expect(f.signing.uploadDocument).toHaveBeenCalledTimes(1);
    expect((await (await upload('same', 'different')).json()).error.code).toBe('idempotency_conflict');
    f.signing.uploadDocument.mockRejectedValueOnce(new Error('failure'));
    expect((await upload('retry')).status).toBe(500);
    expect((await upload('retry')).status).toBe(201);
  } finally { await f.close(); }
});

test('a failed atomic upload may be retried immediately', async () => {
  const f = await fixture();
  try {
    f.failFinish();
    const upload = () => f.call('/v1/documents', {
      method: 'POST', headers: { 'content-type': 'application/pdf', 'idempotency-key': 'crash' }, body: 'pdf',
    });
    expect((await upload()).status).toBe(500);

    expect((await upload()).status).toBe(201);
    expect(f.signing.uploadDocument).toHaveBeenCalledTimes(2);
    expect(f.records.has('account:http:crash')).toBe(true);
  } finally { await f.close(); }
});

test('the same idempotency key is independent across accounts', async () => {
  const f = await fixture();
  try {
    const headers = { 'content-type': 'application/pdf', 'idempotency-key': 'shared' };
    expect((await f.call('/v1/documents', { method: 'POST', headers, body: 'first' })).status).toBe(201);
    expect((await f.call('/v1/documents', { method: 'POST', headers: { ...headers, authorization: 'Bearer ' + secondKey }, body: 'second' })).status).toBe(201);
    expect(f.signing.uploadDocument).toHaveBeenCalledTimes(2);
    expect(f.records.has('account:http:shared')).toBe(true);
    expect(f.records.has('second-account:http:shared')).toBe(true);
  } finally { await f.close(); }
});
