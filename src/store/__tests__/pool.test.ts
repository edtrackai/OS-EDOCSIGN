import {expect,it} from 'vitest';
import pg from 'pg';
import {database,databaseUrl} from './database.js';
import {createPostgresStore} from '../index.js';

it.skipIf(!databaseUrl)('reports idle connection failures and reconnects',async()=>{
  const db=await database();
  const admin=new pg.Client({connectionString:db.adminUrl});
  await admin.connect();
  let reported!:(error:Error)=>void;
  const notified=new Promise<Error>(r=>{reported=r;});
  const store=await createPostgresStore({connectionString:db.serviceUrl,application_name:'pool_test',onError:reported,max:1});
  try {
    await store.ping();
    await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name='pool_test'");
    expect(await notified).toBeInstanceOf(Error);
    await store.ping();
    await expect(store.forAccount('a',async()=>{
      await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name='pool_test'");
      throw new Error('Interrupted transaction');
    })).rejects.toThrow('Interrupted transaction');
    await store.ping();
  }finally{await store.close();await admin.end();await db.close();}
});
