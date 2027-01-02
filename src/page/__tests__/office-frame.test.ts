import express from 'express';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { expect, test } from 'vitest';
import { createPageRouter } from '../index.js';
import { readConfig } from '../../config/index.js';

async function headers(officeFrameOrigins: string[], path: string) {
  const app = express();
  // The service sets this on every answer before the pages are reached.
  app.use((_req, res, next) => { res.set('X-Frame-Options', 'DENY'); next(); });
  app.use(createPageRouter({ officeFrameOrigins }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`);
    expect(response.status).toBe(200);
    return { old: response.headers.get('x-frame-options'), ancestors: /frame-ancestors ([^;]+);/.exec(response.headers.get('content-security-policy')!)?.[1] };
  } finally { server.close(); }
}

test('only the office page can be framed, and only by the listed addresses', async () => {
  const closed = { old: 'DENY', ancestors: "'none'" };
  const id = 'req_' + 'a'.repeat(26);
  const origins = ['https://app.example.com', 'http://localhost:4000'];
  expect(await headers([], '/office')).toEqual(closed);
  expect(await headers(origins, '/office')).toEqual({ old: null, ancestors: 'https://app.example.com http://localhost:4000' });
  for (const page of ['/sign/', '/place/', '/files/']) expect(await headers(origins, page + id), page).toEqual(closed);
});

test('frame addresses are exact, and nothing can be slipped into the header', () => {
  const key = () => randomBytes(32).toString('base64');
  const read = (OFFICE_FRAME_ORIGINS?: string) => readConfig({ DATABASE_URL: 'postgres://user:password@localhost/db', BASE_URL: 'http://localhost:3000',
    LINK_KEY: key(), WEBHOOK_ENCRYPTION_KEY: key(), PROOF_SIGNING_KEY: key(), SMTP_HOST: 'localhost', SMTP_FROM: 'sender@example.com', OFFICE_FRAME_ORIGINS }).officeFrameOrigins;
  expect(read()).toEqual([]);
  expect(read(' https://app.example.com , https://app.example.com,http://localhost:4000,')).toEqual(['https://app.example.com', 'http://localhost:4000']);
  for (const wrong of ['*', "'self'", 'https:', 'app.example.com', 'http://app.example.com', 'https://*.example.com', 'https://app.example.com/', 'https://app.example.com/path',
    'https://user@app.example.com', 'https://app.example.com;script-src', "https://a.example.com 'unsafe-inline'", 'https://app.example.com\nx: y', 'data:text/html', 'https://APP.example.com'])
    expect(() => read(wrong), wrong).toThrow('OFFICE_FRAME_ORIGINS');
});
