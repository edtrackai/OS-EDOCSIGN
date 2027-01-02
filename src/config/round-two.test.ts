import {randomBytes} from 'node:crypto';
import {expect,it} from 'vitest';
import {readConfig} from './index.js';
import {databaseFailure} from '../index.js';
const key=()=>randomBytes(32).toString('base64');
const env=()=>({DATABASE_URL:'postgres://service@localhost/test',BASE_URL:'http://localhost:3000',
  LINK_KEY:key(),WEBHOOK_ENCRYPTION_KEY:key(),PROOF_SIGNING_KEY:key(),SMTP_HOST:'localhost',SMTP_FROM:'sender@example.com'});
it('requires explicit proxy trust for HTTPS and binds local by default',()=>{
  expect(readConfig(env()).listenHost).toBe('127.0.0.1');
  expect(()=>readConfig({...env(),BASE_URL:'https://example.com'})).toThrow('TRUST_PROXY');
  expect(readConfig({...env(),BASE_URL:'https://example.com',TRUST_PROXY:'1'}).trustProxy).toBe(1);
  expect(readConfig({...env(),BASE_URL:'https://example.com',TRUST_PROXY:'false'}).trustProxy).toBe(false);
  const secret=key().replace(/[^A-Za-z0-9]/g,'x');
  expect(readConfig({...env(),TRUST_PROXY:'1',PROXY_SECRET:secret}).proxySecret).toBe(secret);
  expect(readConfig({...env(),TRUST_PROXY:'1',PROXY_SECRET:''}).proxySecret).toBeUndefined();
  for(const wrong of [{TRUST_PROXY:'1',PROXY_SECRET:'short'},{PROXY_SECRET:secret}])expect(()=>readConfig({...env(),...wrong})).toThrow('PROXY_SECRET');
});
it('requires remote database encryption unless explicitly disabled',()=>{
  expect(new URL(readConfig({...env(),DATABASE_URL:'postgres://service@db/test'}).databaseUrl).searchParams.get('sslmode')).toBe('verify-full');
  expect(new URL(readConfig({...env(),DATABASE_URL:'postgres://service@db/test?sslmode=disable',DATABASE_ALLOW_INSECURE:'true'}).databaseUrl).searchParams.get('sslmode')).toBe('disable');
  expect(()=>readConfig({...env(),DATABASE_URL:'postgres://service@db/test?ssl=false'})).toThrow('DATABASE_URL');
});
it('names database setting and contrasts setup failures with refused sign-in',()=>{
  expect(databaseFailure(Object.assign(new Error('private address'),{code:'ECONNREFUSED'}))).toContain('DATABASE_URL cannot be reached');
  expect(databaseFailure(Object.assign(new Error('private password'),{code:'28P01'}))).toContain('sign-in refused');
  expect(databaseFailure(new Error('Database schema version mismatch: expected 2, found none'))).toContain('not set up yet');
  expect(databaseFailure(new Error('Database schema version mismatch: expected 2, found 1'))).toContain('older than this version');
});
