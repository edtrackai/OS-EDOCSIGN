import { randomBytes } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { databaseConnection, readConfig } from './index.js';
import { createPool } from './database.js';

const env = () => ({
  DATABASE_URL: 'postgres://service@localhost/test', BASE_URL: 'http://localhost:3000',
  LINK_KEY: randomBytes(32).toString('base64'), WEBHOOK_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  PROOF_SIGNING_KEY: randomBytes(32).toString('base64'), SMTP_HOST: 'localhost', SMTP_FROM: 'sender@example.com',
});

it('requires explicit opt-out for every insecure remote connection and warns once without credentials', () => {
  const password = randomBytes(16).toString('hex');
  const url = 'postgres://private-role:' + password + '@db.example.com/test?sslmode=disable';
  const warning = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(() => readConfig({ ...env(), DATABASE_URL: url })).toThrow('DATABASE_ALLOW_INSECURE');
    readConfig({ ...env(), DATABASE_URL: url, DATABASE_ALLOW_INSECURE: 'true' });
    expect(warning).toHaveBeenCalledTimes(1);
    const output = warning.mock.calls.flat().join(' ');
    expect(output).toContain('DATABASE_URL');
    expect(output).toContain('disable');
    expect(output).not.toContain(password);
    expect(output).not.toContain('private-role');
  } finally { warning.mockRestore(); }
});

it('requires verified TLS for migration sockets too', async () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const pool = createPool('postgres://migration@db.example.com/test', logger);
  await pool.end();
  expect(() => createPool('postgres://migration@db.example.com/test?sslmode=require', logger)).toThrow('DATABASE_ALLOW_INSECURE');
});


it('warns separately for missing peer verification and refuses transport overrides',()=>{
  const warning=vi.fn();
  const password=randomBytes(16).toString('hex');
  const address='postgres://private-role:'+password+'@127.0.0.2/test';
  expect(new URL(databaseConnection('ADMIN_DATABASE_URL',{ADMIN_DATABASE_URL:address},warning)).searchParams.get('sslmode')).toBe('verify-full');
  expect(warning).not.toHaveBeenCalled();
  expect(()=>databaseConnection('DATABASE_URL',{DATABASE_URL:address,NODE_TLS_REJECT_UNAUTHORIZED:'0'},warning)).toThrow('NODE_TLS_REJECT_UNAUTHORIZED');
  expect(()=>databaseConnection('ADMIN_DATABASE_URL',{ADMIN_DATABASE_URL:address+'?sslmode=no-verify'},warning)).toThrow('DATABASE_ALLOW_INSECURE');
  databaseConnection('ADMIN_DATABASE_URL',{ADMIN_DATABASE_URL:address+'?sslmode=no-verify',DATABASE_ALLOW_INSECURE:'true'},warning);
  expect(warning).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('does not verify'));
  expect(warning.mock.calls.flat().join(' ')).not.toContain(password);
  for(const query of ['?host=127.0.0.2','?hostaddr=127.0.0.2','?sslmode=verify-full&sslmode=disable','?ssl=false','?uselibpqcompat=true']){
    expect(()=>databaseConnection('DATABASE_URL',{DATABASE_URL:address+query})).toThrow('DATABASE_URL');
  }
});
