import { randomBytes, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { ID_PREFIX, OFFICE_ROUTES, EsignError } from '../contract/index.js';
import { createLogger } from '../config/logger.js';

it('retains contract IDs and safe diagnostic fields', () => {
  const lines: string[] = [];
  const logger = createLogger(line => lines.push(line));
  for (const prefix of Object.values(ID_PREFIX)) {
    const value = prefix + '_' + 'a'.repeat(26);
    logger.info('request_finished', { requestId: value, endpointId: value, deliveryId: value,
      reason: 'not_ready', method: 'GET', route: '/v1/signature-requests/:requestId' });
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ requestId: value, endpointId: value, deliveryId: value,
      reason: 'not_ready', method: 'GET', route: '/v1/signature-requests/:requestId' });
  }
  for (const { path } of Object.values(OFFICE_ROUTES)) {
    logger.info('request_finished', { route: path });
    expect(JSON.parse(lines.at(-1)!).route).toBe(path);
  }
  logger.error('request_failed', { error: new EsignError('not_found') });
  expect(JSON.parse(lines.at(-1)!)).toMatchObject({ code: 'not_found', errorClass: 'EsignError' });
});

it('retains class, error codes and stack locations without messages or private data', () => {
  const lines: string[] = [];
  const logger = createLogger(line => lines.push(line));
  const key = randomBytes(32).toString('base64url');
  const token = randomBytes(32).toString('base64url');
  const email = 'signer@example.com';
  const image = 'data:image/png;base64,' + randomBytes(32).toString('base64');
  const bytes = Buffer.from('%PDF-' + randomBytes(32).toString('hex'));
  const privateText = [key, token, email, image, bytes.toString()].join(' ');
  const cause = Object.assign(new Error(privateText), { code: 'EAUTH', responseCode: 535 });
  const error = Object.assign(new TypeError(privateText, { cause }), { code: 'ECONNRESET' });
  logger.error(privateText, { error, key, token, email, image, bytes, reason: privateText, route: '/sign/' + token });
  const parsed = JSON.parse(lines[0]!);
  expect(parsed).toMatchObject({ code: 'ECONNRESET', errorClass: 'TypeError', cause: { code: 'EAUTH', smtpCode: 535 } });
  expect(parsed.stack.some((line: string) => /src\/__tests__\/logger.test.ts:\d+:\d+$/.test(line))).toBe(true);
  for (const secret of [key, token, email, image, bytes.toString()]) expect(lines[0]).not.toContain(secret);
  expect(parsed.route).toBeUndefined();
  logger.error('database_failed', { error: Object.assign(new Error(privateText), { code: '23505' }) });
  expect(JSON.parse(lines[1]!)).toMatchObject({ code: '23505' });
  expect(lines[1]).not.toContain(privateText);
});

it('accepts UUIDs only for job and HTTP correlation identifiers', () => {
  const uuid = randomUUID();
  const lines: string[] = [];
  createLogger(line => lines.push(line)).info('job_failed', {
    jobId: uuid, httpRequestId: uuid, accountId: uuid, requestId: uuid, endpointId: uuid, deliveryId: uuid,
  });
  const parsed = JSON.parse(lines[0]!);
  expect(parsed).toMatchObject({ jobId: uuid, httpRequestId: uuid });
  for (const field of ['accountId', 'requestId', 'endpointId', 'deliveryId']) expect(parsed[field]).toBeUndefined();
});

it('logs the purpose of a certificate only as numbers and dots', () => {
  const lines: string[] = [], logger = createLogger(line => lines.push(line));
  logger.warn('example', { purpose: '1.3.6.1.5.5.7.3.2' });
  logger.warn('example', { purpose: 'secret' });
  expect(lines.map(line => (JSON.parse(line) as { purpose?: string }).purpose)).toEqual(['1.3.6.1.5.5.7.3.2', undefined]);
});
