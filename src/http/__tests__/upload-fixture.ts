import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { expect, vi } from 'vitest';
import { apiKey, fixture } from './fixture.js';

export type UploadFixture = Awaited<ReturnType<typeof fixture>>;

export function pendingUpload(f: UploadFixture, key = apiKey) {
  const req = request(f.baseUrl + '/v1/documents', {
    method: 'POST', headers: {
      authorization: 'Bearer ' + key,
      'content-type': 'application/pdf',
      'transfer-encoding': 'chunked',
      'idempotency-key': randomUUID(),
    },
  });
  const response = new Promise<{ status: number | undefined; retryAfter: string | undefined; body: string }>((resolve, reject) => {
    req.once('response', res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.once('end', () => resolve({ status: res.statusCode, retryAfter: res.headers['retry-after'], body }));
      res.once('error', reject);
    });
    req.once('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('Upload timed out')));
  });
  // A test may deliberately disconnect before receiving an answer.
  void response.catch(() => {});
  req.flushHeaders();
  return { req, response };
}

export async function waitForAdmissions(f: UploadFixture, count: number) {
  await vi.waitFor(() => expect(f.counters.get('auth-ip:127.0.0.1')).toBe(count));
}

export async function expectUnavailable(upload: ReturnType<typeof pendingUpload>) {
  const response = await upload.response;
  expect(response.status).toBe(503);
  expect(Number(response.retryAfter)).toBeGreaterThan(0);
  expect(JSON.parse(response.body).error.code).toBe('unavailable');
}

export async function finish(upload: ReturnType<typeof pendingUpload>) {
  upload.req.end('pdf');
  return upload.response;
}
