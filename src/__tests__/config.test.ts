import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { readConfig, serviceDatabaseRole } from '../config/index.js';
import { createLogger } from '../config/logger.js';

function env() {
  return {
    DATABASE_URL: 'postgres://service@localhost/test', BASE_URL: 'http://localhost:3000',
    LINK_KEY: randomBytes(32).toString('base64'), WEBHOOK_ENCRYPTION_KEY: randomBytes(32).toString('base64'), PROOF_SIGNING_KEY: randomBytes(32).toString('base64'), PROOF_RETIRED_PUBLIC_KEYS: '',
    SMTP_HOST: 'localhost', SMTP_FROM: 'sender@example.com',
  };
}
it('validates origins, keys, ports and SMTP settings without revealing values', () => {
  const valid = env();
  expect(readConfig(valid).baseUrl).toBe(valid.BASE_URL);
  expect(readConfig(valid).accountStorageBytes).toBe(5120*1024*1024);
  expect(readConfig({...valid,ACCOUNT_STORAGE_MB:'0'}).accountStorageBytes).toBe(0);
  expect(()=>readConfig({...valid,ACCOUNT_STORAGE_MB:'-1'})).toThrow('ACCOUNT_STORAGE_MB');
  expect([undefined,'','7','365'].map(days=>readConfig({...valid,ERASE_AFTER_DAYS:days}).eraseAfterDays)).toEqual([30,30,7,365]);
  for(const days of ['0','6','366','30 days','1e2','-7'])expect(()=>readConfig({...valid,ERASE_AFTER_DAYS:days})).toThrow('ERASE_AFTER_DAYS');
  expect(() => readConfig({ ...valid, BASE_URL: 'http://example.com' })).toThrow('BASE_URL');
  expect(() => readConfig({ ...valid, LINK_KEY: Buffer.alloc(32).toString('base64') })).toThrow('LINK_KEY');
  expect(() => readConfig({ ...valid, WEBHOOK_ENCRYPTION_KEY: valid.LINK_KEY })).toThrow('different');
  expect(() => readConfig({ ...valid, PORT: '0' })).toThrow('PORT');
  expect(() => readConfig({ ...valid, SMTP_USER: 'user' })).toThrow('SMTP_PASSWORD');
  expect(() => readConfig({ ...valid, TRUST_PROXY: 'true' })).toThrow('TRUST_PROXY');
});
it('drops sensitive fields and arbitrary message content', () => {
  const lines: string[] = [];
  const logger = createLogger(line => lines.push(line));
  const token = randomBytes(32).toString('hex');
  logger.info(`Bearer ${token}`, { token, key: token, bytes: Buffer.from(token), signature: token, address: 'sender@example.com', attempt: 2 });
  expect(JSON.parse(lines[0]!).attempt).toBe(2);
  expect(lines[0]).not.toContain(token);
  expect(lines[0]).not.toContain('example.com');
});

it('reads the migration service role from the decoded database username', () => {
  expect(serviceDatabaseRole('postgres://service%20role:password@localhost/test')).toBe('service role');
  expect(() => serviceDatabaseRole('postgres://localhost/test')).toThrow('DATABASE_URL must name the service database role');
  expect(() => serviceDatabaseRole('postgres://%00:password@localhost/test')).toThrow('DATABASE_URL must name the service database role');
});
