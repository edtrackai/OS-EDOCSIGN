import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { PDFDocument } from 'pdf-lib';
import { expect } from 'vitest';
import { integration, until } from '../../__tests__/integration-fixture.js';
import { ApiScopeSchema, SENDER_CONFIRMATION, SENDER_CONFIRMATION_MANY, type ApiScope, type SignatureRequest } from '../../contract/index.js';
import { drawPng } from '../../pdf/png-fixtures.js';
import { signFromLink, sha256 } from '../../../examples/outside-client/client.mjs';

const confirmation={version:SENDER_CONFIRMATION.version,accepted:true,confirmedBy:'Sender'} as const;
export async function accessFixture() {
  const f=await integration();
  const service=await f.start();
  const admin=new pg.Client({connectionString:f.db.adminUrl});
  await admin.connect();
  async function seed(label:string){
    const account=await f.account(service);
    const keys={} as Record<ApiScope,string>;
    for(const scope of ApiScopeSchema.options){
      keys[scope]=(await service.keys.createKey({accountId:account.accountId,label:scope,scopes:[scope],expiresAt:null})).plaintext;
    }
    const pdf=await PDFDocument.create();
    pdf.addPage().drawText(label+' document');
    const bytes=await pdf.save();
    const document=await account.client.uploadPdf(bytes,label+'.pdf','shared-document');
    const input=(name:string,send=false,people=1)=>({
      documentId:document.id,title:label+' '+name,senderName:'Sender',send,
      signers:Array.from({length:people},(_,i)=>({key:'s'+i,name:label+' Person '+i,email:label+'-'+name+'-'+i+'@example.com',order:i+1})),
      senderConfirmation:confirmation,
    });
    const draft=await account.client.createRequest(input('draft'),'shared-request');
    const placement=await account.client.createPlacementSession(draft.id);
    const sendDraft=await account.client.createRequest(input('send'));
    const voidDraft=await account.client.createRequest(input('cancel'));
    const active=await account.client.createRequest(input('active',true,2));
    const activeLink=await until(()=>f.mailbox(active.signers[0]!.email));
    const declined=await account.client.createRequest(input('decline',true));
    const declineLink=await until(()=>f.mailbox(declined.signers[0]!.email));
    const terminalDeclined=await account.client.createRequest(input('terminal-decline',true));
    const terminalLink=await until(()=>f.mailbox(terminalDeclined.signers[0]!.email));
    const declinedReply=await request(f.config.baseUrl,'POST','/link/sign/'+terminalDeclined.id+'/decline',token(terminalLink),{reason:'Fixture decline'});
    expect(declinedReply.status).toBe(204);
    const completed=await account.client.createRequest(input('completed',true,2));
    for(const signer of completed.signers)await signFromLink(await until(()=>f.mailbox(signer.email)));
    const finished=await until(async()=>{const r=await account.client.getRequest(completed.id);return r.status==='completed'?r:undefined;});
    async function fileLink(person:number){
      return until(()=>f.mail.find(m=>m.to.email===finished.signers[person]!.email&&m.text.includes('/files/'))?.text.match(/http:\/\/localhost:\d+\/files\/[^\s]+/)?.[0]);
    }
    const files=[await fileLink(0),await fileLink(1)];
    const expired=await account.client.createRequest(input('expired'));
    const completing=await account.client.createRequest(input('failed'));
    const voided=await account.client.createRequest(input('voided'));
    await account.client.voidRequest(voided.id,'Fixture cancellation');
    // Aged and failed states are fixture setup, without waiting a day or exhausting retries.
    for(const [record,state] of [[expired,'expired'],[completing,'completing']] as const){
      await admin.query("UPDATE esign.requests SET data=jsonb_set(data,'{request,status}',to_jsonb($3::text)) WHERE account_id=$1 AND id=$2",[account.accountId,record.id,state]);
    }
    await admin.query("UPDATE esign.requests SET data=jsonb_set(data,'{request,problem}','\"completion_failed\"') WHERE account_id=$1 AND id=$2",[account.accountId,completing.id]);
    await service.store.forAccount(account.accountId,tx=>tx.enqueue({kind:'finalise_request',accountId:account.accountId,requestId:completing.id},'2099-01-01T00:00:00Z'));
    await admin.query("UPDATE esign.jobs SET failed=true WHERE account_id=$1 AND data->>'requestId'=$2 AND data->>'kind'='finalise_request'",[account.accountId,completing.id]);
    const templateInput=(name:string)=>({name:label+' '+name,documentId:document.id,title:label+' from a template',roles:[{key:'s0',label:'First',order:1}]});
    const template=await account.client.createTemplate({...templateInput('template'),reference:label});
    const fromTemplate=(wanted:{id:string;version?:number}|{reference:string;version?:number})=>({template:wanted,senderName:'Sender',send:false,senderConfirmation:confirmation,
      people:[{role:'s0',name:label+' Person',email:label+'-from-template@example.com'}]});
    const batchInput=(wanted:{id:string})=>({template:wanted,senderName:'Sender',senderConfirmation:{...confirmation,version:SENDER_CONFIRMATION_MANY.version},rows:[{people:[{role:'s0',name:label+' Person',email:label+'-batch@example.com'}]}]});
    // One that somebody stopped before anything went out.
    const batch=(await service.batches.prepare({accountId:account.accountId,apiKeyId:(await service.store.system.findApiKeyByHash(sha256(Buffer.from(keys['requests:write']))))!.id,scopes:[]},batchInput({id:template.id}))).batch!;
    await admin.query("UPDATE esign.batches SET data=jsonb_set(data,'{state}','\"stopped\"') WHERE id=$1",[batch.id]);
    const endpoint=await account.client.addWebhook('https://example.com/'+label,['request.completed']);
    // Different on both sides, so that a page or a call with the wrong one is noticed.
    const [width,accentColor]=label==='alpha'?[40,'#174a80']:[30,'#a04000'],logo=drawPng(width,20,()=>[200,width,90,255]),logoSize={width,height:20};
    const saved=await request(f.config.baseUrl,'PUT','/v1/account/look/logo',keys['look:manage'],logo);
    expect([saved.status,(await request(f.config.baseUrl,'PUT','/v1/account/look',keys['look:manage'],{accentColor})).status]).toEqual([200,200]);
    return {...account,logo,logoSize,accentColor,keys,document,input,draft,placement,sendDraft,voidDraft,active,activeLink,declined,declineLink,terminalDeclined,finished,files,expired,completing,voided,endpoint,batch,batchInput,template,templateInput,fromTemplate};
  }
  try{
    const a=await seed('alpha'),b=await seed('beta');
    const keptLogo=async(of:{accountId:string})=>(await admin.query('SELECT logo FROM esign.looks WHERE account_id=$1',[of.accountId])).rows[0].logo as Buffer;
    expect((await keptLogo(a)).equals(await keptLogo(b))).toBe(false);
    return {f,admin,service,a,b,keptLogo,async close(){await admin.end();await f.close();}};
  }catch(error){await admin.end();await f.close();throw error;}
}
export type AccessFixture=Awaited<ReturnType<typeof accessFixture>>;
export type Tenant=AccessFixture['a'];

export async function request(base:string,method:string,path:string,key:string,body?:unknown,idempotencyKey?:string){
  const binary=body instanceof Uint8Array;
  return fetch(base+path,{method,headers:{authorization:'Bearer '+key,...(body===undefined?{}:{'content-type':binary?body[0]===137?'image/png':'application/pdf':'application/json'}),...(idempotencyKey?{'idempotency-key':idempotencyKey}:{})},body:body===undefined?undefined:binary?Buffer.from(body):JSON.stringify(body)}) as Promise<Omit<Response,'json'> & {json():Promise<any>}>;
}
export function token(link:string){return new URLSearchParams(new URL(link).hash.slice(1)).get('t')!;}
export const nonexistent=(id:string)=>id.split('_')[0]+'_'+randomUUID().replaceAll('-','').slice(0,26);
export async function refusal(response:Response,status:number){
  const body=await response.json() as {error:{requestId?:string;code:string}};
  expect(response.status,new URL(response.url).pathname+' '+body.error.code).toBe(status);
  expect(body.error.requestId).toBe(response.headers.get('x-request-id'));
  const {requestId,...error}=body.error;
  return error;
}
export async function sameRefusal(foreign:Response,missing:Response,status=404){
  expect(await refusal(foreign,status)).toEqual(await refusal(missing,status));
}
export async function fileMatches(response:Response,record:SignatureRequest,file:keyof SignatureRequest['hashes']){
  expect(response.status).toBe(200);
  expect(sha256(new Uint8Array(await response.arrayBuffer()))).toBe(record.hashes[file]);
}
