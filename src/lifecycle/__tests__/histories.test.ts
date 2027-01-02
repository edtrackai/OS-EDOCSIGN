import {createHmac,createHash,randomBytes} from 'node:crypto';
import {expect,it} from 'vitest';
import pg from 'pg';
import {deleteRecord} from '../../store/index.js';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin,collect} from './fixture.js';
import {realIds} from '../index.js';
import {contacted} from '../evidence-state.js';
import {CreateSignatureRequestSchema,EsignError,SENDER_CONFIRMATION,SIGNER_CONSENT_VERSION,type Caller,type SignatureRequest,type WebhookEventType,nameDifferenceStatement} from '../../contract/index.js';
import {createWebhookService} from '../../webhooks/index.js';

const seed=Number(process.env.SIGNING_HISTORY_SEED??11062027);
const seconds=Number(process.env.SIGNING_HISTORY_SECONDS??0);
const count=Number(process.env.SIGNING_HISTORY_COUNT??(seconds?100000:24));
const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
function generator(initial:number){
  let x=initial|0;
  return (n:number)=>{x^=x<<13;x^=x>>>17;x^=x<<5;return (x>>>0)%n;};
}
const terminal=new Set(['completed','declined','voided','expired']);

it.skipIf(!databaseUrl)('seeded concurrent random signing histories preserve lifecycle invariants',async()=>{
  console.log(`Signing history seed ${seed}, histories ${count}, duration ${seconds||'fixed count'}`);
  const deadline=seconds?performance.now()+seconds*1000:Infinity;
  let completedHistories=0;
  const f=await fixture(0);
  const admin=new pg.Client({connectionString:f.db.adminUrl});
  await admin.connect();
  const accounts:Caller[]=[f.caller,f.other,{...f.caller,accountId:realIds.next('account')}];
  await f.db.store.system.insertAccount({id:accounts[2]!.accountId,name:'Account',createdAt:new Date().toISOString()});
  const allEvents=['request.sent','request.viewed','request.signer_signed','request.completed','request.declined','request.voided','request.expired'] as WebhookEventType[];
  const receipts=new Map<string,{eventId:string;requestId:string;type:WebhookEventType;attempts:number;ok:boolean}>();
  const webhooks=createWebhookService({store:f.db.store,clock:{now:()=>new Date()},ids:realIds,logger:{info(){},warn(){},error(){}},
    encryptionKey:randomBytes(32),resolver:async()=>[{address:'93.184.216.34',family:4}],
    transport:async({headers,body})=>{
      const event=JSON.parse(body.toString());const id=headers['webhook-id']!;
      const previous=receipts.get(id);
      if(previous)expect(previous.eventId).toBe(event.id);
      const receipt={eventId:event.id,requestId:event.data.requestId,type:event.type,attempts:(previous?.attempts??0)+1,ok:false};
      receipts.set(id,receipt);
      if(receipt.attempts===1)return 503;
      receipt.ok=true;return 204;
    },
  });
  const allowed=new Set(['document_not_opened','typed_name_differs','date_changed','placement_changed','email_limit','invalid_state','invalid_request','link_invalid','not_found','not_ready','unavailable']);
  async function attempt(work:()=>Promise<unknown>){
    try{return await work();}catch(error){if(!(error instanceof EsignError)||!allowed.has(error.code))throw error;return undefined;}
  }
  async function pump(){
    for(let cycle=0;cycle<1000;cycle++){
      const jobs=await f.db.store.system.claimJobs(100,60);
      if(!jobs.length)return;
      for(let offset=0;offset<jobs.length;offset+=8)await Promise.all(jobs.slice(offset,offset+8).map(async claimed=>{
        const j=claimed.job;
        try{
          switch(j.kind){
            case 'invite_signer':await f.service.runInviteSigner(j);break;
            case 'remind_signer':await f.service.runRemindSigner(j);break;
            case 'notify_outcome':await f.service.runNotifyOutcome(j);break;
            case 'finalise_request':await f.service.runFinalise(j);break;
            case 'fan_out_event':await webhooks.runFanOut(j);break;
            case 'deliver_event':await webhooks.runDelivery(j);break;
          }
          await f.db.store.system.completeClaim(claimed.id,claimed.attempt);
        }catch(error){
          if(!(error instanceof EsignError)||error.code!=='unavailable'||claimed.attempt>=4)throw error;
          await f.db.store.system.failClaim(claimed.id,claimed.attempt,'retry',0);
        }
      }));
    }
    throw new Error('Job queue did not drain');
  }
  type History={index:number;caller:Caller;doc:string;hash:string;id:string;pick:(n:number)=>number;oldTokens:string[];ended?:SignatureRequest};
  const read=(h:History)=>f.service.getRequest(h.caller,h.id);
  const live=async(h:History)=>{
    const record=(await f.db.store.forAccount(h.caller.accountId,tx=>tx.getRequest(h.id)))!;
    return record.signerSecrets.filter(s=>s.tokenHash).map(s=>({id:s.signerId,token:createHmac('sha256',f.linkKey).update(h.id+'.'+s.signerId+'.'+s.linkGeneration).digest('base64url')}));
  };
  const submit=async(h:History,t:string,accepted:boolean,stale=false)=>{
    const view=await f.service.openSigning(h.id,t,origin);
    const signature=h.pick(3)===0?{method:'drawn' as const,imagePng:'data:image/png;base64,AAAA'}:h.pick(2)===0?{method:'typed' as const,typedName:'Other',nameDifferenceAccepted:true as const}:{method:'typed' as const,typedName:'Signer'};
    return f.service.submitSignature(h.id,t,{signature,consent:{version:SIGNER_CONSENT_VERSION,accepted:accepted as true},documentSha256:h.hash,printedDate:stale?'1900-01-01 UTC':view.printedDate},origin);
  };
  async function action(h:History){
    const r=await read(h);
    if(terminal.has(r.status))h.ended??=r;
    const links=await live(h);
    const link=links[h.pick(Math.max(links.length,1))];
    const token=link?.token??h.oldTokens.at(-1)??'wrong';
    if(link)h.oldTokens.push(token);
    switch(h.pick(13)){
      case 0:await attempt(()=>f.service.openSigning(h.id,token,origin));break;
      case 1:await attempt(()=>submit(h,token,true));break;
      case 2:await attempt(()=>submit(h,token,false));break;
      case 3:await attempt(()=>f.service.decline(h.id,token,{reason:'Declined'},origin));break;
      case 4:await attempt(()=>f.service.resendRequest(h.caller,h.id,origin));break;
      case 5:await attempt(()=>f.service.voidRequest(h.caller,h.id,'Cancelled',origin));break;
      case 6:await attempt(async()=>collect(await f.service.readFile(h.caller,h.id,'sealed')));break;
      case 7:await attempt(()=>f.service.sendRequest(h.caller,h.id,origin));break;
      case 8:await attempt(()=>f.service.replacePlacement(h.caller,h.id,{mode:'signature_page'}));break;
      case 9:await attempt(()=>f.service.openSigning(h.id,'wrong',origin));break;
      case 10:await attempt(()=>submit(h,token,true,true));break;
      case 11:await attempt(()=>f.service.signingOutcome(h.id,token));break;
      // Every second one is due at once, so that it meets all the others.
      case 12:await attempt(async()=>{
        await f.service.changeReminders(h.caller,h.id,h.pick(3)?h.pick(5)+1:null);
        await admin.query(`UPDATE esign.requests SET data=jsonb_set(data,'{remindAt}','"2026-01-01T00:00:00.000Z"')||jsonb_build_object('signerSecrets',(SELECT jsonb_agg(CASE WHEN s#>>'{reminder,nextAt}' IS NULL THEN s
          ELSE jsonb_set(s,'{reminder,nextAt}','"2026-01-01T00:00:00.000Z"') END ORDER BY n) FROM jsonb_array_elements(data->'signerSecrets') WITH ORDINALITY x(s,n))) WHERE id=$1 AND data->>'remindAt' IS NOT NULL`,[h.id]);
        await f.service.remindDue(100);
      });break;
    }
    if(h.ended)expect(await read(h)).toEqual(h.ended);
  }
  try{
    for(const caller of accounts)await webhooks.createEndpoint(caller,{url:'https://example.com/hooks',events:allEvents});
    for(let offset=0;offset<count&&performance.now()<deadline;offset+=12){
      const histories=await Promise.all(Array.from({length:Math.min(12,count-offset)},async(_,i):Promise<History>=>{
        const index=offset+i,caller=accounts[index%accounts.length]!,pick=generator(seed+index);
        const doc=await f.service.uploadDocument(caller,{filename:'document.pdf',bytes:Buffer.from('PDF '+index)});
        const input=CreateSignatureRequestSchema.parse({documentId:doc.id,title:'History '+index,senderName:'Sender',send:pick(2)===0,
          signers:[1,1+pick(2),2].map((order,j)=>({key:'s'+j,name:'Signer',email:`history${index}-${j}@example.com`,order})),
          senderConfirmation:{version:SENDER_CONFIRMATION.version,accepted:true,confirmedBy:'Sender'}});
        const make=()=>f.db.store.forAccount(caller.accountId,async tx=>{
          const prior=await tx.beginIdempotent('history-'+index,'fingerprint',new Date().toISOString());
          if(prior)return prior.response!.body as SignatureRequest;
          const r=await f.service.createRequest(caller,input,origin,tx);
          await tx.finishIdempotent('history-'+index,{status:201,body:r});return r;
        });
        const [one,two]=await Promise.all([make(),make()]);expect(one).toEqual(two);
        if(one.status==='draft'){
          const session=await f.service.createPlacementSession(caller,one.id);
          const t=new URLSearchParams(new URL(session.url).hash.slice(1)).get('t')!;
          let view=await f.service.openPlacement(one.id,t);
          if(index%7===0){
            await f.db.store.forAccount(caller.accountId,async tx=>{
              const current=(await tx.lockRequest(one.id))!;
              current.request.signers[0]!.key+='-changed';
              await tx.updateRequest(current);
            });
            await expect(f.service.savePlacement(one.id,t,{revision:view.revision,placement:{mode:'signature_page'}})).rejects.toMatchObject({code:'placement_changed'});
            const refreshed=await f.service.openPlacement(one.id,t);
            expect(refreshed.revision).toBe(view.revision+1);
            view=refreshed;
          }
          const empty=await f.service.savePlacement(one.id,t,{revision:view.revision,placement:{mode:'fields',fields:[]}});
          await expect(f.service.sendRequest(caller,one.id,origin)).rejects.toMatchObject({code:'invalid_request',issues:expect.arrayContaining([{path:'signers.0',message:expect.stringContaining('Signer')}])});
          await f.service.savePlacement(one.id,t,{revision:empty.revision,placement:{mode:'signature_page'}});
          await expect(f.service.savePlacement(one.id,t,{revision:view.revision,placement:{mode:'signature_page'}})).rejects.toMatchObject({code:'placement_changed'});
          await f.service.sendRequest(caller,one.id,origin);
        }
        return {index,caller,doc:doc.id,hash:doc.presentedSha256,id:one.id,pick,oldTokens:[]};
      }));
      // Exercise endpoint creation and deletion without removing the permanent receiver.
      const extra=await webhooks.createEndpoint(accounts[0]!,{url:'https://example.com/extra',events:['request.sent']}).catch(()=>null);
      if(extra)await webhooks.deleteEndpoint(accounts[0]!,extra.id);
      const [invitation]=await f.db.store.system.claimJobs(1,60,['invite_signer']);
      if(invitation?.job.kind==='invite_signer'){
        const j=invitation.job,h=histories.find(x=>x.id===j.requestId)!;
        let entered!:()=>void,release!:()=>void;
        const started=new Promise<void>(resolve=>{entered=resolve;});
        const hold=new Promise<void>(resolve=>{release=resolve;});
        f.blockMail(async()=>{entered();await hold;});
        const sending=f.service.runInviteSigner(j);
        await started;
        try{
          f.advance(60000);
          await f.service.resendRequest(h.caller,h.id,origin);
          await f.service.voidRequest(h.caller,h.id,'Cancelled',origin);
          await expect(deleteRecord(admin,h.caller.accountId,'request',h.id,'History check',h.id,new Date().toISOString())).rejects.toMatchObject({code:'invalid_state'});
        }finally{release();await sending;f.blockMail();}
        await f.db.store.system.completeClaim(invitation.id,invitation.attempt);
      }
      await pump();
      const drawing=histories.find(h=>h.index%3===1);
      if(drawing&&(await read(drawing)).status==='in_progress'){
        const link=(await live(drawing))[0];
        if(link){
          const view=await f.open(drawing.id,link.token);
          let entered!:()=>void,release!:()=>void;
          const started=new Promise<void>(resolve=>{entered=resolve;});
          const hold=new Promise<void>(resolve=>{release=resolve;});
          f.blockImage(async()=>{entered();await hold;});
          const signing=f.service.submitSignature(drawing.id,link.token,{signature:{method:'drawn',imagePng:'data:image/png;base64,AAAA'},consent:{version:SIGNER_CONSENT_VERSION,accepted:true},documentSha256:drawing.hash,printedDate:view.printedDate},origin);
          const rejected=expect(signing).rejects.toMatchObject({code:'link_invalid'});
          await started;
          try{f.advance(60000);await f.service.resendRequest(drawing.caller,drawing.id,origin);}
          finally{release();f.blockImage();}
          await rejected;
        }
      }
      for(let round=0;round<4;round++){
        if(round===1)f.advance(-60000);
        if(round===2)f.advance(60000);
        await Promise.all(histories.map(action));
        await pump();
      }
      for(const h of histories){
        const r=await read(h);
        if(r.status==='in_progress'&&h.pick(3)===0)await f.service.voidRequest(h.caller,h.id,'Cancelled',origin);
      }
      for(let round=0;round<3;round++){
        await Promise.all(histories.map(async h=>{
          if((await read(h)).status!=='in_progress'||h.index%5===0)return;
          await Promise.all((await live(h)).map(async link=>{await f.open(h.id,link.token);if(h.index%5===1)await expect(submit(h,link.token,true,true)).rejects.toMatchObject({code:'date_changed'});await submit(h,link.token,true);}));
        }));
        await pump();
      }
      f.advance(15*86400000);
      for(const h of histories)if(h.index%2===0&&(await read(h)).status==='in_progress')
        expect((await f.service.voidRequest(h.caller,h.id,'Late cancellation',origin)).status).toBe('expired');
      await f.service.expireDue(100);
      f.advance(-14*86400000);
      await pump();
      const mailIds=new Set(f.messages.map(m=>m.messageId));
      for(const h of histories){
        const r=await read(h),events=await f.service.listEvidence(h.caller,h.id);
        expect(terminal.has(r.status)).toBe(true);
        const signed=events.filter(e=>e.type==='signed');
        expect(new Set(signed.map(e=>e.signerId)).size).toBe(signed.length);
        for(const e of signed){
          const index=events.indexOf(e);
          expect(events.slice(0,index).some(v=>v.type==='document_delivered'&&v.signerId===e.signerId)).toBe(true);
          expect(e.statement?.version).toBe(SIGNER_CONSENT_VERSION);
          const signer=r.signers.find(s=>s.id===e.signerId)!;
          expect(e.signature?.nameDifferenceStatement).toBe(e.signature?.typedName==='Other'?nameDifferenceStatement(signer.name):null);
          for(const predecessor of r.signers.filter(s=>s.order<signer.order))expect(events.slice(0,index).some(v=>v.type==='signed'&&v.signerId===predecessor.id)).toBe(true);
        }
        expect(events[0]?.type).toBe('created');
        expect(events.map(e=>e.occurredAt)).toEqual(events.map(e=>e.occurredAt).sort());
        expect(events.every(e=>e.documentSha256===h.hash)).toBe(true);
        expect(events.filter(e=>e.type==='sent')).toHaveLength(1);
        const expectedType=r.status==='completed'?'completed':r.status;
        expect(events.filter(e=>e.type===expectedType)).toHaveLength(1);
        if(r.status==='completed')expect(digest(await collect(await f.service.readFile(h.caller,h.id,'sealed')))).toBe(r.hashes.sealed);
        const foreign=accounts.find(a=>a.accountId!==h.caller.accountId)!;
        await expect(f.service.getRequest(foreign,h.id)).rejects.toMatchObject({code:'not_found'});
        await expect(f.service.getDocument(foreign,h.doc)).rejects.toMatchObject({code:'not_found'});
        const record=(await f.db.store.forAccount(h.caller.accountId,tx=>tx.getRequest(h.id)))!;
        for(const s of record.signerSecrets.filter(s=>s.outcomeTokenHash)){
          const token=createHmac('sha256',f.linkKey).update(h.id+'.'+s.signerId+'.'+s.linkGeneration).digest('base64url');
          expect(await f.service.signingOutcome(h.id,token)).toMatchObject({requestStatus:r.status,signerStatus:r.signers.find(x=>x.id===s.signerId)?.status,endedAt:expect.any(String)});
          await expect(f.service.openSigning(h.id,token,origin)).rejects.toMatchObject({code:'link_invalid'});
        }
        for(const token of h.oldTokens.filter(t=>!record.signerSecrets.some(s=>s.outcomeTokenHash===digest(Buffer.from(t)))))
          await expect(f.service.signingOutcome(h.id,token)).rejects.toMatchObject({code:'link_invalid'});
        for(const s of record.signerSecrets.filter(contacted)){
          if(r.signers.find(x=>x.id===s.signerId)?.status==='declined')continue;
          expect([...mailIds].some(id=>id.startsWith(h.id+'.'+s.signerId+'.'+r.status))).toBe(true);
        }
        if(r.status!=='completed')for(const s of record.signerSecrets.filter(s=>!contacted(s)))
          expect([...mailIds].some(id=>id.startsWith(h.id+'.'+s.signerId+'.'+r.status))).toBe(false);
        const delivered=[...receipts.values()].filter(v=>v.requestId===h.id);
        const mapping={sent:'request.sent',document_delivered:'request.viewed',signed:'request.signer_signed',completed:'request.completed',declined:'request.declined',voided:'request.voided',expired:'request.expired'} as const;
        for(const [evidenceType,eventType] of Object.entries(mapping))expect(delivered.filter(v=>v.type===eventType&&v.ok)).toHaveLength(events.filter(e=>e.type===evidenceType).length);
        expect(delivered.every(v=>v.ok&&v.attempts>=2)).toBe(true);
        await expect(f.service.resendRequest(h.caller,h.id,origin)).rejects.toMatchObject({code:'invalid_state'});
        expect(await read(h)).toEqual(r);
        for(const [id,v] of receipts)if(v.requestId===h.id)receipts.delete(id);
        if(h.index%17===0){
          const page=await f.service.listRequests(h.caller,{limit:100});
          const position=page.data.findIndex(item=>item.id===h.id);
          const boundary=position>=0?await f.service.listRequests(h.caller,{limit:position+1}):null;
          const cursor=boundary?.nextCursor;
          const next=cursor?await f.service.listRequests(h.caller,{limit:1,cursor}):null;
          await deleteRecord(admin,h.caller.accountId,'request',h.id,'History check',h.id,new Date().toISOString());
          await deleteRecord(admin,h.caller.accountId,'document',h.doc,'History check',h.doc,new Date().toISOString());
          await expect(f.service.getRequest(h.caller,h.id)).rejects.toMatchObject({code:'not_found'});
          if(cursor){
            expect(await f.service.listRequests(h.caller,{limit:1,cursor})).toEqual(next);
            await expect(f.service.listRequests(foreign,{limit:1,cursor})).rejects.toMatchObject({code:'invalid_request'});
          }
          for(const s of record.signerSecrets.filter(s=>s.outcomeTokenHash)){
            const token=createHmac('sha256',f.linkKey).update(h.id+'.'+s.signerId+'.'+s.linkGeneration).digest('base64url');
            await expect(f.service.signingOutcome(h.id,token)).rejects.toMatchObject({code:'link_invalid'});
          }
        }
        completedHistories++;
      }
      f.messages.length=0;
    }
    console.log(`Seed ${seed}: completed ${completedHistories} histories`);
    const remaining=await admin.query("SELECT count(*)::int AS count FROM esign.jobs WHERE NOT failed");
    expect(remaining.rows[0].count).toBe(0);
    const stored=await admin.query("SELECT count(*)::int AS count FROM esign.requests WHERE data->'request'->>'status' IN ('in_progress','completing')");
    expect(stored.rows[0].count).toBe(0);
    const sizes=(await admin.query(`SELECT
      (SELECT count(*)::int FROM esign.blobs) AS blobs,
      (SELECT count(*)::int FROM esign.documents) AS documents,
      (SELECT count(*)::int FROM esign.requests WHERE data->'request'->>'status'='completed') AS completed,
      (SELECT count(*)::int FROM esign.requests CROSS JOIN LATERAL jsonb_array_elements(data->'signerSecrets') s WHERE s->'signature'->>'imageBlobKey' IS NOT NULL) AS drawings`)).rows[0];
    expect(sizes.blobs).toBe(2*(sizes.documents+sizes.completed)+sizes.drawings);
  }finally{await admin.end();await f.db.close();}
},seconds?seconds*1000+120000:Math.max(55_000,count*1000));
