import { EsignError } from '../contract/index.js';

const transientCodes = new Set([
  // Socket and name-resolution failures reported by Node's PostgreSQL driver.
  'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'EPIPE', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH',
  'EHOSTDOWN', 'ENETDOWN', 'EAI_AGAIN', 'ERR_SOCKET_CLOSED',
  // PostgreSQL connection, shutdown/recovery, resource, timeout and concurrency failures.
  '08000', '08001', '08003', '08004', '08006', '08007',
  '57P01', '57P02', '57P03', '57P05', '53100', '53200', '53300', '53400', '57014', '55P03', '25P03', '40001', '40P01',
]);

// pg currently emits these specific connection and timeout errors without codes.
// Accept them only when rejecting a direct driver operation, never application work.
const uncodedDriverErrors = new Set([
  'Connection terminated', 'Connection terminated unexpectedly', 'Connection terminated due to connection timeout',
  'timeout exceeded when trying to connect', 'Query read timeout', 'Client has encountered a connection error and is not queryable', 'Client was closed and is not queryable', 'timeout expired',
  'Cannot use a pool after calling end on the pool',
]);

export function translateDatabaseError(error: unknown, fromDriver = false): never {
  if (error instanceof Error && !(error instanceof EsignError)) {
    const code = (error as NodeJS.ErrnoException).code;
    // Raised by the database itself when something new comes into a closed account, see `closures.ts`.
    if (code === 'OEC01') throw new EsignError('account_closed', { cause: error });
    if ((typeof code === 'string' && transientCodes.has(code)) ||
      (fromDriver && code === undefined && uncodedDriverErrors.has(error.message))) {
      throw new EsignError('unavailable', { cause: error });
    }
  }
  throw error;
}

export function translateDriverError(error: unknown): never {
  return translateDatabaseError(error, true);
}
