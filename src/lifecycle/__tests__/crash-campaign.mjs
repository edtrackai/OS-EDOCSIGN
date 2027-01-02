// Run separately after pnpm build with TEST_DATABASE_URL pointing at an isolated PostgreSQL instance.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { fork, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { PDFDocument } from 'pdf-lib';
import { startService, ApiScopeSchema, SENDER_CONFIRMATION } from '../../../dist/index.js';
import { createPostgresStore, migrate } from '../../../dist/store/index.js';
import { createApiKeyService } from '../../../dist/keys/index.js';
import { realClock, realIds } from '../../../dist/lifecycle/index.js';
import { readConfig } from '../../../dist/config/index.js';
import { createClient, sha256, signFromLink } from '../../../examples/outside-client/client.mjs';

if(process.argv[2]==='child'){
  const gate=process.env.CAMPAIGN_GATE;
  await startService(readConfig(),{
    runWorker:process.env.CAMPAIGN_WORKER!=='off',
    mailer:{async send(message){
      process.send({kind:'mail',message});
      if(gate==='mail')await new Promise(()=>{});
      if(gate==='mail-refuse')throw new Error('Simulated connection drop');
      await delay(20);
    }},
    webhook:{
      resolver:async()=>[{address:'93.184.216.34',family:4}],
      transport:async({headers,body})=>{
        process.send({kind:'delivery',id:headers['webhook-id'],event:JSON.parse(body.toString())});
        if(gate==='delivery')await new Promise(()=>{});
        if(gate==='delivery-refuse')return 503;
        await delay(20);return 204;
      },
    },
  });
  process.send({kind:'ready'});
}else{
  const seed=Number(process.env.CRASH_SEED??11072027);
  let random=seed|0;
  const pick=n=>{random^=random<<13;random^=random>>>17;random^=random<<5;return (random>>>0)%n;};
  console.log('Crash campaign seed',seed);
  const adminUrl=process.env.TEST_DATABASE_URL;
  assert(adminUrl);
  const root=new pg.Client({connectionString:adminUrl});
  await root.connect();
  const suffix=randomBytes(7).toString('hex'),name='crash_'+suffix,role='service_'+suffix,password=randomBytes(24).toString('hex');
  await root.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${password}'`);
  await root.query('CREATE DATABASE '+name);
  const dbUrl=new URL(adminUrl);dbUrl.pathname='/'+name;
  let db=new pg.Client({connectionString:dbUrl.toString()});await db.connect();
  await migrate(db,role);
  const serviceUrl=new URL(dbUrl);serviceUrl.username=role;serviceUrl.password=password;
  const keyStore=await createPostgresStore(serviceUrl.toString());
  const keys=createApiKeyService({store:keyStore,clock:realClock,ids:realIds});
  const account=await keys.createAccount('Campaign account');
  const other=await keys.createAccount('Other account');
  const apiKey=(await keys.createKey({accountId:account.id,label:'Campaign',scopes:ApiScopeSchema.options,expiresAt:null})).plaintext;
  const otherKey=(await keys.createKey({accountId:other.id,label:'Campaign',scopes:ApiScopeSchema.options,expiresAt:null})).plaintext;
  await keyStore.close();
  const port=async()=>{const s=createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;};
  const p1=await port();let p2;do p2=await port();while(p2===p1);
  const baseUrl='http://localhost:'+p1;
  const env={...process.env,DATABASE_URL:serviceUrl.toString(),BASE_URL:baseUrl,LINK_KEY:randomBytes(32).toString('base64'),WEBHOOK_ENCRYPTION_KEY:randomBytes(32).toString('base64'),SMTP_HOST:'localhost',SMTP_FROM:'sender@example.com'};
  const children=new Set(),mail=[],deliveries=[];
  let stops=0,restarts=0,dbRestarts=0;
  const until=async(read,label)=>{for(let i=0;i<2000;i++){const v=await read();if(v)return v;await delay(10);}throw new Error('Timed out: '+label);};
  async function start(p,gate='',worker=true){
    const child=fork(fileURLToPath(import.meta.url),['child'],{env:{...env,PORT:String(p),CAMPAIGN_GATE:gate,CAMPAIGN_WORKER:worker?'on':'off'},stdio:['ignore','ignore','ignore','ipc']});
    children.add(child);
    let ready=false;
    child.on('message',v=>{if(v.kind==='mail')mail.push(v.message);else if(v.kind==='delivery')deliveries.push(v);else if(v.kind==='ready')ready=true;});
    await until(()=>ready,'start service');restarts++;
    return child;
  }
  async function kill(child){
    const ended=once(child,'exit');child.kill('SIGKILL');await ended;children.delete(child);stops++;
  }
  async function releaseLeases(){
    // Advance persistent lease and retry deadlines to simulate waiting through the full recovery interval.
    await db.query("UPDATE esign.jobs SET lease=now()-interval '1 second',due=least(due,now()) WHERE lease IS NOT NULL AND NOT failed");
  }
  const client=createClient({baseUrl,apiKey}),second=createClient({baseUrl:'http://localhost:'+p2,apiKey});
  const foreign=createClient({baseUrl:'http://localhost:'+p2,apiKey:otherKey});
  const pdf=await PDFDocument.create();pdf.addPage().drawText('Campaign document');const bytes=await pdf.save();
  const create=(c,doc,email)=>c.createRequest({documentId:doc.id,title:'Campaign',senderName:'Sender',signers:[{key:'one',name:'Signer',email,order:1}],senderConfirmation:{version:SENDER_CONFIRMATION.version,accepted:true,confirmedBy:'Sender'}},email);
  const link=email=>until(()=>mail.find(m=>m.to.email===email&&m.text.includes('/sign/'))?.text.split('\n').at(-1),'invitation');
  const status=async id=>(await db.query("SELECT data->'request'->>'status' AS status FROM esign.requests WHERE id=$1",[id])).rows[0]?.status;
  const complete=async(c,r)=>{await until(async()=>await status(r.id)==='completed','completion');const result=await c.getRequest(r.id);assert.equal(sha256(await c.download(r.id,'sealed')),result.hashes.sealed);assert.equal((await c.evidence(r.id)).filter(e=>e.type==='signed').length,1);};
  try{
    let a=await start(p1,'mail'),b=await start(p2,'',false);
    if(process.env.CAMPAIGN_UPLOAD_ANSWER_GAP==='1'){
      // Deliberately pause the HTTP idempotency response after the document transaction commits.
      await db.query(`
        CREATE FUNCTION esign.pause_upload_answer() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.id='http:upload-answer-gap' AND NEW.data->'response'<>'null'::jsonb THEN PERFORM pg_sleep(30); END IF; RETURN NEW; END $$;
        CREATE TRIGGER pause_upload_answer BEFORE UPDATE ON esign.idempotency FOR EACH ROW EXECUTE FUNCTION esign.pause_upload_answer();
      `);
      const pending=client.uploadPdf(bytes,'upload-answer-gap.pdf','upload-answer-gap').catch(()=>null);
      await until(async()=>Number((await db.query("SELECT count(*) FROM esign.documents WHERE account_id=$1 AND data->>'filename'='upload-answer-gap.pdf'",[account.id])).rows[0].count)===1,'committed upload before answer');
      await until(async()=>Number((await db.query("SELECT count(*) FROM pg_stat_activity WHERE usename=$1 AND wait_event='PgSleep' AND query LIKE 'UPDATE esign.idempotency%'",[role])).rows[0].count)>0,'paused idempotency answer');
      await kill(a);
      await db.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename=$1 AND wait_event='PgSleep' AND query LIKE 'UPDATE esign.idempotency%'",[role]);
      await pending;
      await db.query('DROP TRIGGER pause_upload_answer ON esign.idempotency');
      await db.query("UPDATE esign.idempotency SET started=now()-interval '11 minutes' WHERE id='http:upload-answer-gap'");
      await second.uploadPdf(bytes,'upload-answer-gap.pdf','upload-answer-gap');
      const published=Number((await db.query("SELECT count(*) FROM esign.documents WHERE account_id=$1 AND data->>'filename'='upload-answer-gap.pdf'",[account.id])).rows[0].count);
      console.log({seed,stops,serviceStarts:restarts,publishedDocuments:published});
      assert.equal(published,1,'upload committed before the HTTP idempotency answer was recorded');
      process.exitCode=0;
    }else{
    await client.addWebhook('https://example.com/hooks',['request.sent','request.completed']);
    const doc=await client.uploadPdf(bytes,'mail.pdf','mail-upload');
    const r=await client.createRequest({documentId:doc.id,title:'Campaign',senderName:'Sender',signers:[{key:'one',name:'Signer',email:'mail@example.com'}],senderConfirmation:{version:SENDER_CONFIRMATION.version,accepted:true,confirmedBy:'Sender'}},'mail-request');
    const mailed=await link('mail@example.com');
    await delay(pick(8));await kill(a);await releaseLeases();a=await start(p1);
    await until(()=>mail.filter(m=>m.to.email==='mail@example.com').length>=2,'invitation retry');
    assert.equal(mail.filter(m=>m.to.email==='mail@example.com')[0].messageId,mail.filter(m=>m.to.email==='mail@example.com')[1].messageId);
    await signFromLink(mailed);await complete(client,r);
    console.log('Recovered invitation after SIGKILL');

    const upload=client.uploadPdf(bytes,'crash-upload.pdf','crash-upload').catch(()=>null);
    await delay(pick(18));await kill(a);await upload;
    await db.query("UPDATE esign.idempotency SET started=now()-interval '11 minutes' WHERE data->'response'='null'::jsonb");
    a=await start(p1);
    const uploaded=await second.uploadPdf(bytes,'crash-upload.pdf','crash-upload');
    assert.equal(sha256(bytes),uploaded.sha256);
    const documents=(await db.query("SELECT count(*)::int AS n FROM esign.documents WHERE account_id=$1 AND data->>'filename'='crash-upload.pdf'",[account.id])).rows[0].n;
    assert.equal(documents,1,'duplicate upload after recovery');
    console.log('Recovered upload after SIGKILL');

    const signing=await create(second,uploaded,'sign@example.com');
    const signLink=await link('sign@example.com');
    const sign=signFromLink(signLink).catch(()=>null);
    await delay(10+pick(25));await kill(a);await sign;
    await releaseLeases();a=await start(p1);
    if(await status(signing.id)==='in_progress')await signFromLink(signLink).catch(async error=>{if(await status(signing.id)==='in_progress')throw error;});
    await complete(second,signing);
    console.log('Recovered signing after SIGKILL');

    const sealing=await create(second,uploaded,'seal@example.com');
    await signFromLink(await link('seal@example.com'));
    const leased=await until(async()=>{
      const row=await db.query("SELECT id FROM esign.jobs WHERE data->>'kind'='finalise_request' AND data->>'requestId'=$1 AND lease IS NOT NULL",[sealing.id]);
      return row.rowCount||(await status(sealing.id)==='completed'?'completed':null);
    },'sealing lease');
    await delay(pick(8));await kill(a);await releaseLeases();a=await start(p1,'delivery');
    await complete(second,sealing);
    console.log('Recovered sealing after SIGKILL; lease observed:',leased===1);

    const delivering=await create(second,uploaded,'delivery@example.com');
    await until(()=>deliveries.find(d=>d.event.data.requestId===delivering.id),'delivery gate');
    const delivery=deliveries.find(d=>d.event.data.requestId===delivering.id);
    await delay(pick(8));await kill(a);await releaseLeases();a=await start(p1);
    await until(()=>deliveries.filter(d=>d.id===delivery.id).length>=2,'delivery retry');
    assert.equal(deliveries.filter(d=>d.id===delivery.id)[1].event.id,delivery.event.id);
    await signFromLink(await link('delivery@example.com'));await complete(second,delivering);
    console.log('Recovered webhook delivery after SIGKILL');

    await kill(b);b=await start(p2);
    const [x,y]=await Promise.all([create(client,uploaded,'two-a@example.com'),create(second,uploaded,'two-b@example.com')]);
    await Promise.all([signFromLink(await link('two-a@example.com')),signFromLink(await link('two-b@example.com'))]);
    await Promise.all([complete(client,x),complete(second,y)]);
    await assert.rejects(foreign.getRequest(x.id),{code:'not_found'});
    console.log('Two running service copies preserved account isolation and completion');

    if(process.env.CAMPAIGN_PG_CTL&&process.env.CAMPAIGN_PG_DATA){
      await db.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename=$1",[role]);
      await db.end();await root.end();
      execFileSync(process.env.CAMPAIGN_PG_CTL,['-D',process.env.CAMPAIGN_PG_DATA,'stop','-m','immediate'],{stdio:'ignore'});
      execFileSync(process.env.CAMPAIGN_PG_CTL,['-D',process.env.CAMPAIGN_PG_DATA,'-l',process.env.CAMPAIGN_PG_DATA+'/log','-o','-h 127.0.0.1 -p '+new URL(adminUrl).port,'start'],{stdio:'ignore'});
      dbRestarts++;
      db=new pg.Client({connectionString:dbUrl.toString()});await db.connect();
      await until(async()=>{try{return (await fetch(baseUrl+'/readyz')).ok;}catch{return false;}},'database reconnect');
      assert.equal((await client.getRequest(x.id)).status,'completed');
      const after=await create(second,uploaded,'database@example.com');
      await signFromLink(await link('database@example.com'));await complete(second,after);
      console.log('Recovered real PostgreSQL immediate shutdown and restart');
    }
    console.log({seed,stops,serviceStarts:restarts,databaseRestarts:dbRestarts,acceptedMail:mail.length,webhookAttempts:deliveries.length});
    }
  }finally{
    for(const child of children)await kill(child);
    await db.end().catch(()=>{});
    const cleanup=new pg.Client({connectionString:adminUrl});await cleanup.connect();
    await cleanup.query('DROP DATABASE '+name+' WITH (FORCE)');await cleanup.query('DROP ROLE '+role);await cleanup.end();
    await root.end().catch(()=>{});
  }
}
