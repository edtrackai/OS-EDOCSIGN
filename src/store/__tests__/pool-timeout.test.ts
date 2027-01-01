import { expect, it } from 'vitest';
import pg from 'pg';
import { createPostgresStore } from '../index.js';
import { database, databaseUrl } from './database.js';

it.skipIf(!databaseUrl)('a full PostgreSQL pool returns unavailability and recovers after the connection is released', async()=>{
  const db=await database();
  const store=await createPostgresStore({connectionString:db.serviceUrl,max:1,connectionTimeoutMillis:1000});
  let release!:()=>void;
  let entered!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const ready=new Promise<void>(resolve=>{entered=resolve;});
  const held=store.forAccount('test-account',async()=>{entered();await gate;});
  try{
    await ready;
    await expect(store.system.findApiKeyByHash('unused')).rejects.toMatchObject({code:'unavailable',status:503,cause:expect.objectContaining({message:'timeout exceeded when trying to connect'})});
    release();await held;
    expect(await store.system.findApiKeyByHash('unused')).toBeNull();
  }finally{release();await held;await store.close();await db.close();}
},15_000);

it.skipIf(!databaseUrl)('an uncoded driver query timeout destroys the interrupted transaction and permits later queries',async()=>{
  const db=await database();
  const store=await createPostgresStore({connectionString:db.serviceUrl,query_timeout:1000});
  const admin=new pg.Client({connectionString:db.adminUrl});
  try{
    await admin.connect();await admin.query('BEGIN');
    await admin.query('LOCK TABLE esign.requests IN ACCESS EXCLUSIVE MODE');
    await expect(store.forAccount('test-account',tx=>tx.getRequest('unused'))).rejects.toMatchObject({code:'unavailable',status:503,cause:expect.objectContaining({message:'Query read timeout'})});
    await admin.query('ROLLBACK');
    expect(await store.forAccount('test-account',tx=>tx.getRequest('unused'))).toBeNull();
  }finally{await admin.end();await store.close();await db.close();}
},20_000);
