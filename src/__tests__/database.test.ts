import { expect, it, vi } from 'vitest';
import { createPool } from '../config/database.js';

it('handles idle PostgreSQL connection errors', async () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const pool = createPool('postgres://migrator@localhost/test', logger);
  try {
    const error = Object.assign(new Error('Connection ended'), { code: '57P01' });
    expect(() => pool.emit('error', error)).not.toThrow();
    expect(logger.error).toHaveBeenCalledExactlyOnceWith('database_idle_connection_failed', { error });
  } finally { await pool.end(); }
});

it('reports an unreachable database without exposing its address', async () => {
  const { createServer } = await import('node:net');
  const { randomBytes } = await import('node:crypto');
  const { connectStore } = await import('../index.js');
  const { readConfig } = await import('../config/index.js');
  const listener = createServer();
  await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve));
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP address');
  await new Promise<void>(resolve => listener.close(() => resolve()));
  const password = randomBytes(32).toString('hex');
  const config = readConfig({
    DATABASE_URL: `postgres://test:${password}@127.0.0.1:${address.port}/test`,
    BASE_URL: 'http://localhost:3000',
    LINK_KEY: randomBytes(32).toString('base64'),
    WEBHOOK_ENCRYPTION_KEY: randomBytes(32).toString('base64'), PROOF_SIGNING_KEY: randomBytes(32).toString('base64'),
    SMTP_HOST: 'localhost', SMTP_FROM: 'sender@example.com',
  });
  await expect(connectStore(config)).rejects.toThrow('DATABASE_URL cannot be reached');
});

it('rejects malformed migration database URLs with the setting name',()=>{
  const logger={info:vi.fn(),warn:vi.fn(),error:vi.fn()};
  for(const url of ['invalid-url','postgres://localhost/test','postgres://migrator@localhost/']){
    expect(()=>createPool(url,logger)).toThrow('ADMIN_DATABASE_URL');
  }
});
