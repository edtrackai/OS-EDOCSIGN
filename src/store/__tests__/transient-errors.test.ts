import { expect, it } from 'vitest';
import { translateDatabaseError, translateDriverError } from '../errors.js';

it.each([
  ['connection refused or lost', ['ECONNREFUSED','ECONNRESET','ECONNABORTED','EPIPE','ETIMEDOUT','EHOSTUNREACH','ENETUNREACH','EHOSTDOWN','ENETDOWN','EAI_AGAIN','ERR_SOCKET_CLOSED','08000','08001','08003','08004','08006','08007']],
  ['shutdown or recovery', ['57P01','57P02','57P03','57P05']],
  ['resource limits', ['53100','53200','53300','53400']],
  ['statement and lock time limits', ['57014','55P03','25P03']],
  ['serialization and deadlock', ['40001','40P01']],
] as const)('translates %s with a safe cause', (_, codes) => {
  for(const code of codes){
    const error=Object.assign(new Error('Private database details'),{code});
    expect(()=>translateDatabaseError(error)).toThrow(expect.objectContaining({code:'unavailable',status:503,cause:error}));
  }
});

it('translates uncoded driver connection failures only at the driver boundary',()=>{
  for(const message of ['Connection terminated','Connection terminated unexpectedly','Connection terminated due to connection timeout','timeout exceeded when trying to connect','Query read timeout','Client has encountered a connection error and is not queryable','Client was closed and is not queryable','timeout expired','Cannot use a pool after calling end on the pool']){
    const error=new Error(message);
    expect(()=>translateDriverError(error)).toThrow(expect.objectContaining({code:'unavailable',status:503,cause:error}));
    try{translateDatabaseError(error);}catch(caught){expect(caught).toBe(error);}
  }
});
it('preserves programming errors and constraint errors',()=>{
  for(const error of [new TypeError('Programming fault'),Object.assign(new Error('Unknown column'),{code:'42703'}),Object.assign(new Error('Unique violation'),{code:'23505'})]){
    try{translateDriverError(error);}catch(caught){expect(caught).toBe(error);}
  }
});
