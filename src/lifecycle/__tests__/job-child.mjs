import {registerHooks} from 'node:module';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';

registerHooks({resolve(specifier,context,next){
  if(specifier.startsWith('.')&&specifier.endsWith('.js')&&context.parentURL){
    const candidate=new URL(specifier.slice(0,-3)+'.ts',context.parentURL);
    if(existsSync(fileURLToPath(candidate)))return next(candidate.href,context);
  }
  return next(specifier,context);
}});
const {createPostgresStore,createPostgresBlobStore}=await import('../../store/index.ts');
const {createSigningService,realIds}=await import('../index.ts');
const {createWorker}=await import('../../worker/index.ts');
const db=await createPostgresStore(process.env.TEST_CHILD_DATABASE);
const blobs=await createPostgresBlobStore(process.env.TEST_CHILD_DATABASE);
const send=(type,fields={})=>process.send({type,...fields});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const key=generateKeyPairSync('ed25519');
const raw=key.publicKey.export({type:'spki',format:'der'}).subarray(-32);
let mode,kind,release,calls=0,mailed=false;
const gate=async()=>{send('held');await new Promise(resolve=>{release=resolve;});};
const store={...db,async forAccount(a,work){
  const result=await db.forAccount(a,work);
  calls++;
  // Accepted: the mail server took the email, and that was written down. However often the database was asked before.
  if((mode==='before_mail'&&calls===1)||(mode==='accepted'&&mailed)){mailed=false;await gate();}
  return result;
}};
const logger={info(){},warn(message){send(message);},error(message){send(message);}};
const clock={now:()=>new Date('2026-01-01T00:00:00Z')};
const service=createSigningService({store,blobs,clock,ids:realIds,logger,linkKey:Buffer.from(process.env.TEST_CHILD_LINK_KEY,'hex'),baseUrl:'https://example.com',
  proofSigner:{keys:()=>[{keyId:hash(raw).slice(0,16),algorithm:'Ed25519',publicKey:raw.toString('base64url'),status:'active'}],sign:payload=>sign(null,payload,key.privateKey).toString('base64url')},
  mailer:{async send(message,signal){signal?.throwIfAborted();send('mail',{id:message.messageId});mailed=true;}},
  pdf:{async seal(){if(mode==='seal')await gate();if(mode==='fail')throw new Error('Sealing failed');const sealed=Buffer.from('sealed '+process.pid),certificate=Buffer.from('certificate '+process.pid);return {sealed,certificate,sealedSha256:hash(sealed),certificateSha256:hash(certificate)};}}
});
const worker=createWorker({system:db.system,signing:{...service,...Object.fromEntries(['runInviteSigner','runNotifyOutcome','runFinalise'].map(name=>[name,async(...args)=>{try{await service[name](...args);}finally{send('handler_done');}}]))},webhooks:{async runFanOut(){},async runDelivery(){}},clock,logger,retryDelaySeconds:()=>null,leaseSeconds:1});
process.on('message',async message=>{
  if(message.type==='release'){release?.();return;}
  if(message.type==='close'){await db.close();await blobs.close();process.disconnect();return;}
  mode=message.mode;kind=message.kind;calls=0;mailed=false;
  try{const claimed=await worker.tick([kind]);send('done',{claimed});}catch{send('error');}
});
send('ready');
