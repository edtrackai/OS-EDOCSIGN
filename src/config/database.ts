import pg from 'pg';
import { CommandError } from '../cli/index.js';
import { databaseConnection } from './index.js';
import type { Logger } from '../contract/index.js';

export function createPool(connectionString: string, logger: Logger): pg.Pool {
  try {
    connectionString=databaseConnection('ADMIN_DATABASE_URL',{...process.env,ADMIN_DATABASE_URL:connectionString});
  } catch(error) {
    throw new CommandError((error as Error).message);
  }
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 10_000 });
  pool.on('error', error => logger.error('database_idle_connection_failed', { error }));
  return pool;
}
