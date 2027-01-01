import pg from 'pg';
import { expect,it,vi } from 'vitest';
import { setTimeout as delay } from 'node:timers/promises';
import { SIGNER_CONSENT_VERSION } from '../../contract/index.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { fixture,origin,collect } from './fixture.js';

it.skipIf(!databaseUrl)('signing and sealing proceed while an upload holds the account lock and another upload waits',async()=>{
  const f=await fixture();
  const admin=new pg.Client({connectionString:f.db.adminUrl});
  await admin.connect();
  const uploads:Promise<unknown>[]=[];
  try{
    const r=await f.create([1]);
    await f.invite();
    const account=f.caller.accountId;
    // An uncommitted conflicting insert pauses the first real upload after it takes the advisory lock.
    await admin.query('BEGIN');
    await admin.query('INSERT INTO esign.blobs VALUES($1,$2,$3)',[account,'blocked-original',Buffer.from('PDF')]);
    const document=(prefix:string)=>({ ...f.doc,accountId:account,id:prefix,blobKey:prefix+'-original',presentedBlobKey:prefix+'-presented'});
    const first=f.db.blobs.putDocumentUpload(document('blocked'),[
      {key:'blocked-original',bytes:Buffer.from('PDF')},{key:'blocked-presented',bytes:Buffer.from('PDF')},
    ],4*1024*1024);
    uploads.push(first);
    void first.catch(()=>{});
    await vi.waitFor(async()=>{
      await admin.query('SELECT pg_stat_clear_snapshot()');
      const result=await admin.query(`SELECT 1 FROM pg_stat_activity a JOIN pg_locks l ON l.pid=a.pid
        WHERE a.usename=$1 AND a.wait_event_type='Lock' AND a.query LIKE 'INSERT INTO esign.blobs%'
        AND l.locktype='advisory' AND l.granted`,[f.db.role]);
      expect(result.rowCount).toBe(1);
    });
    const second=f.db.blobs.putDocumentUpload(document('second'),[
      {key:'second-original',bytes:Buffer.from('PDF')},{key:'second-presented',bytes:Buffer.from('PDF')},
    ],4*1024*1024);
    uploads.push(second);
    let finished=false;
    void second.then(()=>{finished=true;},()=>{finished=true;});
    await vi.waitFor(async()=>{
      await admin.query('SELECT pg_stat_clear_snapshot()');
      const result=await admin.query("SELECT 1 FROM pg_stat_activity WHERE usename=$1 AND wait_event_type='Lock' AND query LIKE 'SELECT pg_advisory_xact_lock%'",[f.db.role]);
      expect(result.rowCount).toBe(1);
    });

    await f.open(r.id,f.token(0));
    await f.service.submitSignature(r.id,f.token(0),{
      signature:{method:'drawn',imagePng:'data:image/png;base64,AAAA'},
      consent:{version:SIGNER_CONSENT_VERSION,accepted:true},documentSha256:f.doc.sha256,printedDate:'2026-01-01 UTC',
    },origin);
    await f.finalise(r.id);
    expect((await f.service.getRequest(f.caller,r.id)).status).toBe('completed');
    expect((await collect(await f.service.readFile(f.caller,r.id,'sealed'))).byteLength).toBeGreaterThan(0);
    expect((await collect(await f.service.readFile(f.caller,r.id,'certificate'))).byteLength).toBeGreaterThan(0);

    // Exercise both the ordinary three-second lock timeout and the twelve-second client query timeout.
    await delay(12_500);
    expect(finished).toBe(false);
    await admin.query('ROLLBACK');
    await Promise.all(uploads);
    expect(await f.db.blobs.size(account,'second-presented')).toBe(3);
  }finally{
    await admin.query('ROLLBACK');
    await Promise.allSettled(uploads);
    await admin.end();
    await f.db.close();
  }
},30_000);
