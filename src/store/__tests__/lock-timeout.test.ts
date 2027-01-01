import {expect,it} from 'vitest';
import pg from 'pg';
import {database,databaseUrl} from './database.js';

it.skipIf(!databaseUrl)('both pools translate lock timeouts to unavailable and recover',async()=>{
  const db=await database();
  const admin=new pg.Client({connectionString:db.adminUrl});
  await admin.connect();
  try{
    await admin.query("INSERT INTO esign.requests VALUES('a','r','{}')");
    await admin.query('BEGIN');
    await admin.query("SELECT * FROM esign.requests WHERE id='r' FOR UPDATE");
    await admin.query("INSERT INTO esign.blobs VALUES('a','file',$1)",[Buffer.from('PDF')]);
    const started=Date.now();
    await Promise.all([
      expect(db.store.forAccount('a',tx=>tx.lockRequest('r'))).rejects.toMatchObject({code:'unavailable'}),
      expect(db.blobs.put('a','file',Buffer.from('PDF'))).rejects.toMatchObject({code:'unavailable'}),
    ]);
    expect(Date.now()-started).toBeLessThan(5000);
    await admin.query('ROLLBACK');
    expect(await db.store.forAccount('a',tx=>tx.lockRequest('r'))).toEqual({});
    await db.blobs.put('a','file',Buffer.from('PDF'));
    expect(await db.blobs.get('a','file')).toEqual(Buffer.from('PDF'));
  }finally{await admin.end();await db.close();}
},10000);
