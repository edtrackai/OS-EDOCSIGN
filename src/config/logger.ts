import { ERROR_DEFINITIONS, ID_PREFIX, API_ROUTES, LINK_ROUTES, OFFICE_ROUTES, PAGE_ROUTES, PEOPLE_ROUTES, SIGN_IN_ROUTES, SYSTEM_ROUTES, EsignError, type Logger } from '../contract/index.js';

const id = new RegExp(`^(?:${Object.values(ID_PREFIX).join('|')})_[a-z0-9]{26}$`);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const routes = new Set<string>([
  ...Object.values(API_ROUTES).map(route => route.path),
  ...Object.values(LINK_ROUTES).map(route => route.path),
  ...Object.values(OFFICE_ROUTES).map(route => route.path),
  ...[...Object.values(SIGN_IN_ROUTES), ...Object.values(PEOPLE_ROUTES)].map(route => route.path),
  ...Object.values(PAGE_ROUTES), ...Object.values(SYSTEM_ROUTES),
]);
const codes = new Set(Object.keys(ERROR_DEFINITIONS));
const systemCodes = /^(?:E[A-Z][A-Z0-9_]{1,24}|[0-9A-Z]{5}|[245][0-9]{2})$/;
const label = /^[a-z][a-z_]{0,60}$/;
const errorClass = /^[A-Z][A-Za-z0-9]{0,40}(?:Error|Exception)$/;

function safeCode(value: unknown): value is string {
  return typeof value === 'string' && (codes.has(value) || systemCodes.test(value));
}

export function describeError(error: unknown): Record<string, unknown> {
  if (error instanceof EsignError) return { code: error.code, errorClass: 'EsignError',
    ...(error.cause instanceof Error && error.cause !== error ? { cause: describeErrorWithoutCause(error.cause) } : {}) };
  if (!(error instanceof Error)) return { errorClass: 'UnknownError' };
  const candidate = error as Error & { code?: unknown; responseCode?: unknown };
  const name = error.constructor.name;
  const stack = (error.stack ?? '').split('\n').slice(1).flatMap(line => {
    const match = line.match(/^\s*at\s+(?:.*?\s+\()?((?:file:\/\/)?[^\s()]+|node:[^\s()]+):(\d+):(\d+)\)?$/);
    if (!match) return [];
    const file = match[1]!;
    const source = file.match(/(?:^|\/)((?:src|dist|node_modules)\/[A-Za-z0-9_./@-]+\.(?:[cm]?js|ts))$/)?.[1]
      ?? file.match(/^(node:[A-Za-z0-9_./-]+)$/)?.[1];
    return source ? [`${source}:${match[2]}:${match[3]}`] : [];
  }).slice(0, 10);
  return {
    errorClass: name === 'Error' || errorClass.test(name) ? name : 'Error',
    ...(safeCode(candidate.code) ? { code: candidate.code } : {}),
    ...(typeof candidate.responseCode === 'number' && /^[245][0-9]{2}$/.test(String(candidate.responseCode)) ? { smtpCode: candidate.responseCode } : {}),
    stack,
    ...(error.cause instanceof Error && error.cause !== error ? { cause: describeErrorWithoutCause(error.cause) } : {}),
  };
}

function describeErrorWithoutCause(error: Error) {
  const candidate = error as Error & { code?: unknown; responseCode?: unknown };
  return {
    errorClass: errorClass.test(error.constructor.name) ? error.constructor.name : 'Error',
    ...(safeCode(candidate.code) ? { code: candidate.code } : {}),
    ...(typeof candidate.responseCode === 'number' && /^[245][0-9]{2}$/.test(String(candidate.responseCode)) ? { smtpCode: candidate.responseCode } : {}),
  };
}

function safeField(key: string, value: unknown): boolean {
  if (['attempt', 'status', 'durationMs', 'count', 'port'].includes(key)) return typeof value === 'number' && Number.isFinite(value);
  if (typeof value !== 'string') return false;
  if (key === 'jobId' || key === 'httpRequestId') return uuid.test(value) || id.test(value);
  if (key.endsWith('Id')) return id.test(value);
  if (key === 'route') return routes.has(value);
  if (key === 'method') return ['GET', 'POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS'].includes(value);
  if (key === 'code') return safeCode(value);
  if (key === 'purpose') return /^[0-9.]{3,100}$/.test(value);
  if (key === 'kind' || key === 'reason') return label.test(value) && value.length <= 40;
  return false;
}

export function createLogger(write: (line: string) => void = console.log): Logger {
  function log(level: string, message: string, fields: Record<string, unknown> = {}) {
    const safe = Object.fromEntries(Object.entries(fields).filter(([key, value]) => safeField(key, value)));
    const diagnostic = fields.error === undefined ? {} : describeError(fields.error);
    write(JSON.stringify({ time: new Date().toISOString(), level, message: label.test(message) ? message : 'service_message', ...safe, ...diagnostic }));
  }
  return {
    info: (message, fields) => log('info', message, fields),
    warn: (message, fields) => log('warn', message, fields),
    error: (message, fields) => log('error', message, fields),
  };
}
