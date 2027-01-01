// Long, separate campaign against the compiled owned lifecycle and worker.
// The joined HTTP/PDF wiring is tested separately after it implements contract4.
import assert from 'node:assert/strict';
import {fork,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {createHash,createPrivateKey,createPublicKey,generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {join} from 'node:path';
import pg from 'pg';

const build=process.env.OWNED_BUILD_DIR;
assert(build,'OWNED_BUILD_DIR must contain the compiled lifecycle, worker and store');
const modulePath=name=>pathToFileURL(join(build,name,'index.js')).href;
const {createPostgresStore,createPostgresBlobStore,migrate}=await import(modulePath('store'));
const {createSigningService,realClock,realIds}=await import(modulePath('lifecycle'));
const {createWorker}=await import(modulePath('worker'));
const {createWebhookService}=await import(modulePath('webhooks'));
const {SENDER_CONFIRMATION,SIGNER_CONSENT_VERSION,CreateSignatureRequestSchema}=await import(modulePath('contract'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const logger={info(){},warn(){},error(){}};

if(process.argv[2]==='child'){
  const store=await createPostgresStore(process.env.CAMPAIGN_SERVICE_DB);
  const blobs=await createPostgresBlobStore(process.env.CAMPAIGN_SERVICE_DB);
  const privateKey=createPrivateKey({key:Buffer.from(process.env.CAMPAIGN_PROOF_KEY,'base64'),format:'der',type:'pkcs8'});
  const raw=createPublicKey(privateKey).export({format:'der',type:'spki'}).subarray(-32);
  const proofSigner={sign:bytes=>sign(null,bytes,privateKey).toString('base64url'),keys:()=>[{algorithm:'Ed25519',keyId:hash(raw).slice(0,16),publicKey:raw.toString('base64url'),status:'active'}]};
  const pdf={
    async inspect(bytes){await delay(80);return {sha256:hash(bytes),presentedSha256:hash(bytes),presented:bytes,pages:[{widthPt:600,heightPt:800}]}},
    assertPlacement(){},assertTypedSignature(){},async assertSignatureImage(){},formatName:name=>name,canPrintName:()=>true,
    formatDate:instant=>new Date(instant).toISOString().slice(0,10)+' UTC',
    async seal(input){process.send({kind:'sealing',requestId:input.requestId});await delay(250);
      const sealed=Buffer.from(JSON.stringify(input)),certificate=Buffer.from('Evidence '+hash(sealed));
      return {sealed,certificate,sealedSha256:hash(sealed),certificateSha256:hash(certificate)};}
  };
  const service=createSigningService({store,blobs,pdf,clock:realClock,ids:realIds,logger,proofSigner,linkKey:Buffer.from(process.env.CAMPAIGN_LINK_KEY,'base64'),
    baseUrl:'https://example.com',accountEmailsPerDay:1000,mailer:{async send(message){process.send({kind:'mail',message});await delay(250);}}});
  const webhooks=createWebhookService({store,clock:realClock,ids:realIds,logger,encryptionKey:Buffer.from(process.env.CAMPAIGN_WEBHOOK_KEY,'base64'),
    resolver:async()=>[{address:'93.184.216.34',family:4}],transport:async({headers,body})=>{process.send({kind:'delivery',deliveryId:headers['webhook-id'],event:JSON.parse(body.toString())});await delay(250);return 204;}});
  const worker=createWorker({system:store.system,signing:service,webhooks,clock:realClock,logger,retryDelaySeconds:()=>1});
  worker.start();
  async function action(m){
    if(m.op==='upload'){
      const bytes=Buffer.from('Campaign '+m.filename);
      const answer={key:m.key,fingerprint:hash(bytes),status:201,owner:randomUUID()};
      const previous=await store.forAccount(m.caller.accountId,tx=>tx.beginIdempotent(answer.key,answer.fingerprint,new Date().toISOString(),answer.owner));
      if(previous?.response)return previous.response.body;
      if(previous)throw new Error('Upload reservation in progress');
      return service.uploadDocument(m.caller,{filename:m.filename,bytes},answer);
    }
    if(m.op==='create'){
      const input=CreateSignatureRequestSchema.parse({documentId:m.documentId,title:'Campaign',senderName:'Sender',signers:[{key:'one',name:'Signer',email:m.email}],
        senderConfirmation:{version:SENDER_CONFIRMATION.version,accepted:true,confirmedBy:'Sender'}});
      return store.forAccount(m.caller.accountId,async tx=>{
        const previous=await tx.beginIdempotent(m.key,hash(JSON.stringify(input)),new Date().toISOString());
        if(previous?.response)return previous.response.body;
        const request=await service.createRequest(m.caller,input,{ip:null,userAgent:null},tx);
        await tx.finishIdempotent(m.key,{status:201,body:request});return request;
      });
    }
    if(m.op==='sign'){
      const origin={ip:null,userAgent:null};
      const view=await service.openSigning(m.requestId,m.token,origin);
      for await(const _ of (await service.readSigningDocument(m.requestId,m.token,origin)).pieces){}
      await service.submitSignature(m.requestId,m.token,{signature:{method:'typed',typedName:view.signerName},consent:{version:SIGNER_CONSENT_VERSION,accepted:true},documentSha256:view.documentSha256,printedDate:view.printedDate},origin);
      return true;
    }
    if(m.op==='endpoint')return webhooks.createEndpoint(m.caller,{url:'https://example.com/hook',events:['request.sent','request.completed']});
    throw new Error('Unknown campaign operation');
  }
  process.on('message',async m=>{try{process.send({kind:'reply',seq:m.seq,value:await action(m)});}catch(e){process.send({kind:'reply',seq:m.seq,error:e.code??'internal_error'});}});
  process.send({kind:'ready'});
}else{
  const seconds=Number(process.env.CAMPAIGN_SECONDS??600),seed=Number(process.env.CRASH_SEED??12072027);
  let random=seed|0;const pick=n=>{random^=random<<13;random^=random>>>17;random^=random<<5;return (random>>>0)%n;};
  const url=process.env.TEST_DATABASE_URL;assert(url);
  let root=new pg.Client({connectionString:url});await root.connect();
  const suffix=randomBytes(7).toString('hex'),name='round2_'+suffix,role='service_'+suffix,password=randomBytes(24).toString('hex');
  await root.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${password}'`);
  await root.query('CREATE DATABASE '+name);
  const dbUrl=new URL(url);dbUrl.pathname='/'+name;
  let admin=new pg.Client({connectionString:dbUrl.toString()});await admin.connect();await migrate(admin,role);
  const serviceUrl=new URL(dbUrl);serviceUrl.username=role;serviceUrl.password=password;
  const store=await createPostgresStore(serviceUrl.toString()),blobs=await createPostgresBlobStore(serviceUrl.toString());
  const callers=Array.from({length:2},()=>({accountId:realIds.next('account'),apiKeyId:realIds.next('apiKey'),scopes:[]}));
  for(const c of callers)await store.system.insertAccount({id:c.accountId,name:'Campaign account',createdAt:new Date().toISOString()});
  const pair=generateKeyPairSync('ed25519');
  const env={...process.env,CAMPAIGN_SERVICE_DB:serviceUrl.toString(),CAMPAIGN_PROOF_KEY:pair.privateKey.export({type:'pkcs8',format:'der'}).toString('base64'),
    CAMPAIGN_LINK_KEY:randomBytes(32).toString('base64'),CAMPAIGN_WEBHOOK_KEY:randomBytes(32).toString('base64')};
  const mail=new Map(),deliveries=new Map(),sealing=new Set(),children=new Set();
  let starts=0,stops=0,dbRestarts=0,rounds=0,seq=0;
  const stages={upload:0,invitation:0,sign:0,sealing:0,delivery:0};
  async function until(read,label){for(let i=0;i<3000;i++){const v=await read();if(v)return v;await delay(10);}throw new Error('Timed out '+label);}
  async function start(){
    const child=fork(fileURLToPath(import.meta.url),['child'],{env,stdio:['ignore','ignore','inherit','ipc']});
    const pending=new Map();let ready=false;
    child.on('message',m=>{
      if(m.kind==='ready')ready=true;
      if(m.kind==='mail'){
        const prior=mail.get(m.message.messageId);
        if(prior)assert.equal(prior.text,m.message.text);
        mail.set(m.message.messageId,m.message);
      }
      if(m.kind==='delivery'){
        const prior=deliveries.get(m.deliveryId);
        if(prior)assert.equal(prior.id,m.event.id);
        deliveries.set(m.deliveryId,m.event);
      }
      if(m.kind==='sealing')sealing.add(m.requestId);
      if(m.kind==='reply'){const p=pending.get(m.seq);if(p){pending.delete(m.seq);p(m.error?{error:m.error}:m.value);}}
    });
    child.once('exit',()=>{for(const reply of pending.values())reply({error:'stopped'});pending.clear();children.delete(child);});
    child.call=m=>new Promise(resolve=>{const id=++seq;pending.set(id,resolve);child.send({...m,seq:id});});
    children.add(child);await until(()=>ready,'start');starts++;return child;
  }
  let workers=[];
  async function replace(){
    await Promise.all(workers.map(async w=>{const exited=once(w,'exit');w.kill('SIGKILL');await exited;stops++;}));
    await admin.query("UPDATE esign.jobs SET lease=now()-interval '1 second',due=least(due,now()) WHERE lease IS NOT NULL AND NOT failed");
    workers=await Promise.all([start(),start()]);
  }
  async function call(i,op){const value=await workers[i].call(op);if(value?.error)throw new Error(op.op+' '+value.error);return value;}
  async function invitation(email){return until(()=>[...mail.values()].find(m=>m.to.email===email&&m.text.includes('/sign/')),'mail');}
  const token=m=>new URLSearchParams(new URL(m.text.split('\n').at(-1)).hash.slice(1)).get('t');
  async function record(i,id){return store.forAccount(callers[i].accountId,tx=>tx.getRequest(id));}
  const started=performance.now();
  try{
    workers=await Promise.all([start(),start()]);
    for(let i=0;i<2;i++)await call(i,{op:'endpoint',caller:callers[i]});
    console.log('Owned crash campaign seed',seed,'seconds',seconds);
    while(performance.now()-started<seconds*1000){
      const stage=Object.keys(stages)[pick(5)];stages[stage]++;
      const uploads=callers.map((caller,i)=>({op:'upload',caller,filename:`round-${rounds}-${i}.pdf`,key:`upload-${rounds}-${i}`}));
      let docs;
      if(stage==='upload'){
        const pending=uploads.map((op,i)=>workers[i].call(op));
        await delay(pick(40));await replace();await Promise.all(pending);
        await admin.query("UPDATE esign.idempotency SET started=now()-interval '11 minutes' WHERE id=ANY($1::text[]) AND data->'response'='null'::jsonb",[uploads.map(x=>x.key)]);
        docs=await Promise.all(uploads.map((op,i)=>call(i,op)));
      }else docs=await Promise.all(uploads.map((op,i)=>call(i,op)));
      const emails=callers.map((_,i)=>`round-${rounds}-${i}@example.com`);
      const requests=await Promise.all(callers.map((caller,i)=>call(i,{op:'create',caller,documentId:docs[i].id,email:emails[i],key:`request-${rounds}-${i}`})));
      if(stage==='invitation'){await invitation(emails[0]);await replace();}
      if(stage==='delivery'){await until(()=>[...deliveries.values()].some(e=>requests.some(r=>r.id===e.data.requestId)),'webhook');await replace();}
      const links=await Promise.all(emails.map(invitation));
      const signatures=requests.map((r,i)=>({op:'sign',requestId:r.id,token:token(links[i])}));
      if(stage==='sign'){
        const pending=signatures.map((op,i)=>workers[i].call(op));
        await delay(pick(15));await replace();await Promise.all(pending);
      }else await Promise.all(signatures.map((op,i)=>call(i,op)));
      for(let i=0;i<2;i++)if((await record(i,requests[i].id)).request.status==='in_progress')await call(i,signatures[i]);
      if(stage==='sealing'){await until(()=>requests.some(r=>sealing.has(r.id)),'sealing');await replace();}
      for(let i=0;i<2;i++){
        const completed=await until(async()=>{const r=await record(i,requests[i].id);return r.request.status==='completed'?r:null;},'completion');
        const events=await store.forAccount(callers[i].accountId,tx=>tx.listEvidence(completed.request.id));
        assert.equal(events.filter(e=>e.type==='signed').length,1);
        assert.equal(events.filter(e=>e.type==='completed').length,1);
        assert.equal(hash(await blobs.get(callers[i].accountId,completed.sealedBlobKey)),completed.request.hashes.sealed);
        assert.equal(hash(completed.proof),completed.request.hashes.proof);
        assert.equal(await store.forAccount(callers[1-i].accountId,tx=>tx.getRequest(completed.request.id)),null);
        await until(()=>[...deliveries.values()].some(e=>e.type==='request.completed'&&e.data.requestId===completed.request.id),'completed webhook');
        await until(()=>[...mail.values()].some(m=>m.to.email===emails[i]&&m.messageId.includes('.completed.')),'completion email');
        assert.equal((await admin.query("SELECT count(*)::int AS n FROM esign.documents WHERE account_id=$1 AND data->>'filename'=$2",[callers[i].accountId,uploads[i].filename])).rows[0].n,1);
      }
      rounds++;
      if(!dbRestarts&&performance.now()-started>seconds*400&&process.env.CAMPAIGN_PG_CTL&&process.env.CAMPAIGN_PG_DATA){
        await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename=$1',[role]);
        await admin.end();await root.end();
        execFileSync(process.env.CAMPAIGN_PG_CTL,['-D',process.env.CAMPAIGN_PG_DATA,'stop','-m','immediate'],{stdio:'ignore'});
        execFileSync(process.env.CAMPAIGN_PG_CTL,['-D',process.env.CAMPAIGN_PG_DATA,'-l',process.env.CAMPAIGN_PG_DATA+'/log','-o','-h 127.0.0.1 -p '+new URL(url).port,'start'],{stdio:'ignore'});
        root=new pg.Client({connectionString:url});await root.connect();
        admin=new pg.Client({connectionString:dbUrl.toString()});await admin.connect();dbRestarts++;
        await until(async()=>{try{await store.ping();return true;}catch{return false;}},'database reconnect');
      }
      if(rounds%10===0)console.log({rounds,stops,starts,dbRestarts});
    }
    console.log({seed,rounds,histories:rounds*2,stages,stops,starts,dbRestarts,mailIds:mail.size,deliveryIds:deliveries.size});
  }finally{
    await Promise.all([...children].map(async w=>{const exited=once(w,'exit');w.kill('SIGKILL');await exited;}));
    await store.close();await blobs.close();await admin.end();
    await root.query('DROP DATABASE '+name+' WITH (FORCE)');await root.query('DROP ROLE '+role);await root.end();
  }
}
