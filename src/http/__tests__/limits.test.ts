import { expect, test } from 'vitest';
import { fixture, id, token } from './fixture.js';

test('API key and link request limits', async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 121; i++) {
      const response = await f.call('/v1/documents/doc_' + 'a'.repeat(26));
      expect(response.status).toBe(i === 120 ? 429 : 200);
      // Each of these limits counts for one minute.
      expect(response.headers.get('retry-after')).toBe(i === 120 ? '60' : null);
      await response.text();
    }
    for (let i = 0; i < 61; i++) {
      const response = await f.call('/link/sign/' + id, { headers: { authorization: 'Bearer ' + token } });
      expect(response.status).toBe(i === 60 ? 429 : 200);
      await response.text();
    }
  } finally { await f.close(); }
});

test('forged forwarding headers do not change the failed-key limit', async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 31; i++) {
      const response = await f.call('/v1/signature-requests', { headers: { authorization: 'Bearer bad', 'x-forwarded-for': '192.0.2.' + i } });
      expect(response.status).toBe(i === 30 ? 429 : 401);
    }
  } finally { await f.close(); }
});

test('wrong calls from one address cannot lock out a valid signer at another address', async () => {
  const { request } = await import('node:http');
  const { EsignError } = await import('../../contract/index.js');
  const f = await fixture();
  try {
    f.signing.openSigning.mockImplementation(async (_id, presented) => {
      if (presented !== token) throw new EsignError('link_invalid');
      return { title: 'Document' };
    });
    for (let i = 0; i < 121; i++) {
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const req = request(f.baseUrl + '/link/sign/' + id, {
          localAddress: '127.0.0.2', headers: { authorization: 'Bearer ' + 'a'.repeat(43) },
        }, res => { res.resume(); res.once('end', () => resolve(res.statusCode)); });
        req.once('error', reject);
        req.end();
      });
      expect(status).toBe(i < 60 ? 404 : 429);
    }
    const valid = await f.call('/link/sign/' + id, { headers: { authorization: 'Bearer ' + token } });
    expect(valid.status).toBe(200);
    expect((await valid.json()).title).toBe('Document');
  } finally { await f.close(); }
});
