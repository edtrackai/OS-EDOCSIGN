import {expect,it} from 'vitest';
import pg from 'pg';
import {database,databaseUrl} from './database.js';
import {createPostgresStore,migrate,SCHEMA_VERSION} from '../index.js';

it.skipIf(!databaseUrl)('serialises migrations and rejects another schema version',async()=>{
  const db=await database();
  const admin=new pg.Pool({connectionString:db.adminUrl});
  try{
    await Promise.all([migrate(admin,db.role),migrate(admin,db.role)]);
    expect(SCHEMA_VERSION).toBe(11);
    expect((await admin.query('SELECT version FROM esign.schema_version')).rows).toEqual([{version:SCHEMA_VERSION}]);
    await admin.query('UPDATE esign.schema_version SET version=999');
    await expect(createPostgresStore(db.serviceUrl)).rejects.toThrow('Database schema version mismatch');
    await expect(migrate(admin,db.role)).rejects.toThrow('Unsupported database schema version');
  }finally{await admin.end();await db.close();}
});

it.skipIf(!databaseUrl)('sets external storage when migrating version one',async()=>{
  const db=await database();
  const admin=new pg.Client({connectionString:db.adminUrl});
  try{
    await admin.connect();
    await admin.query('ALTER TABLE esign.blobs ALTER COLUMN bytes SET STORAGE EXTENDED');
    await admin.query('UPDATE esign.schema_version SET version=1');
    await migrate(admin,db.role);
    expect((await admin.query("SELECT attstorage FROM pg_attribute WHERE attrelid='esign.blobs'::regclass AND attname='bytes'")).rows[0].attstorage).toBe('e');
    const bytes=Buffer.alloc(1024*1024,65);
    await db.blobs.put('a','new',bytes);
    expect((await admin.query("SELECT pg_column_compression(bytes) AS compression FROM esign.blobs WHERE id='new'")).rows[0].compression).toBeNull();
    expect(await db.blobs.get('a','new')).toEqual(bytes);
  }finally{await admin.end();await db.close();}
});
