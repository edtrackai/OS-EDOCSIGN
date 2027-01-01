import { spawn } from 'node:child_process';
import { once } from 'node:events';
import pg from 'pg';
import { expect,test } from 'vitest';
import { integration,freePort,until } from '../../__tests__/integration-fixture.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { createClient } from '../../../examples/outside-client/client.mjs';

// Run the source entry point in an independent Node process, resolving its emitted-JS import names.
const loader='data:text/javascript,'+encodeURIComponent(`
  import {registerHooks} from 'node:module';
  import {ServerResponse} from 'node:http';
  if(process.env.TEST_HOLD_UPLOAD_RESPONSE==='true'){
    const end=ServerResponse.prototype.end;
    ServerResponse.prototype.end=function(...args){
      if(this.req?.method==='POST'&&this.req.url?.startsWith('/v1/documents'))return this;
      return end.call(this,...args);
    };
  }
  registerHooks({resolve(specifier,context,next){
    try{return next(specifier,context);}
    catch(error){if(specifier.startsWith('.')&&specifier.endsWith('.js'))return next(specifier.replace(/\\.js$/,'.ts'),context);throw error;}
  }});
`);

test.skipIf(!databaseUrl)('a killed service leaves an owned reservation, and independent processes replay one upload',async()=>{
  const f=await integration();
  const admin=new pg.Client({connectionString:f.db.adminUrl});
  await admin.connect();
  const children:ReturnType<typeof spawn>[]=[];
  async function child(holdResponse=false){
    const port=await freePort();
    const processChild=spawn(process.execPath,['--import',loader,'src/index.ts','serve'],{
      env:{...process.env,TEST_HOLD_UPLOAD_RESPONSE:String(holdResponse),DATABASE_URL:f.config.databaseUrl,BASE_URL:f.config.baseUrl,PORT:String(port),
        LINK_KEY:f.config.linkKey.toString('base64'),WEBHOOK_ENCRYPTION_KEY:f.config.encryptionKey.toString('base64'),
        PROOF_SIGNING_KEY:f.config.proofSigningKey.toString('base64'),SMTP_HOST:'localhost',SMTP_FROM:'sender@example.com'},
      stdio:'ignore',
    });
    children.push(processChild);
    const url='http://127.0.0.1:'+port;
    await until(async()=>{
      if(processChild.exitCode!==null)throw new Error('Child service stopped');
      try{if((await fetch(url+'/readyz')).ok)return true;}catch{}
      return undefined;
    });
    return {processChild,url};
  }
  async function counts(documents:number){
    expect((await admin.query('SELECT (SELECT count(*)::int FROM esign.documents) AS documents,(SELECT count(*)::int FROM esign.blobs) AS blobs')).rows[0]).toEqual({documents,blobs:documents*2});
  }
  try{
    const parent=await f.start(false);
    const {apiKey,client}=await f.account(parent);
    const account=(await parent.keys.authenticate(apiKey))!.accountId;
    const first=await child();
    const firstClient=createClient({baseUrl:first.url,apiKey});
    await admin.query("SELECT pg_advisory_lock(hashtextextended('esign.blob:' || $1,0))",[account]);
    const interrupted=firstClient.uploadPdf(f.bytes,'test.pdf','crash-boundary');
    void interrupted.catch(()=>{});
    // The reservation is committed; the file/document transaction cannot commit while this lock is held.
    await until(async()=> (await admin.query("SELECT 1 FROM esign.idempotency WHERE id='http:crash-boundary'")).rowCount?true:undefined);
    const exited=once(first.processChild,'exit');
    first.processChild.kill('SIGKILL');
    await exited;
    await interrupted.catch(()=>{});
    await admin.query('SELECT pg_advisory_unlock_all()');
    await counts(0);
    await expect(client.uploadPdf(f.bytes,'test.pdf','crash-boundary')).rejects.toMatchObject({code:'idempotency_in_progress'});
    await admin.query("UPDATE esign.idempotency SET started=started-interval '11 minutes' WHERE id='http:crash-boundary'");
    const second=await child();
    const secondClient=createClient({baseUrl:second.url,apiKey});
    const results=await Promise.allSettled([client.uploadPdf(f.bytes,'test.pdf','crash-boundary'),secondClient.uploadPdf(f.bytes,'test.pdf','crash-boundary')]);
    expect(results.some(result=>result.status==='fulfilled')).toBe(true);
    const document=await client.uploadPdf(f.bytes,'test.pdf','crash-boundary');
    for(const result of results)if(result.status==='fulfilled')expect(result.value).toEqual(document);
    await counts(1);
    // Suppress the HTTP answer in a disposable child after the upload transaction commits.
    const third=await child(true);
    const thirdClient=createClient({baseUrl:third.url,apiKey});
    const lost=thirdClient.uploadPdf(f.bytes,'test.pdf','lost-answer');
    void lost.catch(()=>{});
    const stored=await until(async()=>{
      const row=(await admin.query("SELECT data->'response' AS response FROM esign.idempotency WHERE id='http:lost-answer'")).rows[0];
      return row?.response?.body;
    });
    const stopped=once(third.processChild,'exit');
    third.processChild.kill('SIGKILL');
    await stopped;
    await expect(lost).rejects.toBeDefined();
    expect(await client.uploadPdf(f.bytes,'test.pdf','lost-answer')).toEqual(stored);
    await admin.query("UPDATE esign.idempotency SET started=started-interval '11 minutes' WHERE id='http:lost-answer'");
    expect(await secondClient.uploadPdf(f.bytes,'test.pdf','lost-answer')).toEqual(stored);
    await counts(2);
  }finally{
    await admin.query('SELECT pg_advisory_unlock_all()');
    for(const processChild of children)if(processChild.exitCode===null&&processChild.signalCode===null){
      const stopped=once(processChild,'exit');processChild.kill('SIGKILL');await stopped;
    }
    await admin.end();await f.close();
  }
},55_000);
