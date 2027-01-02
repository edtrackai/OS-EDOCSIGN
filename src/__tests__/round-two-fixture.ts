import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { crc32, deflateSync } from 'node:zlib';
import { expect, vi } from 'vitest';
import { SENDER_CONFIRMATION, SigningViewSchema, type CreateSignatureRequestInput, type SigningView, type SubmitSignatureInput } from '../contract/index.js';
import { createClient, sha256 } from '../../examples/outside-client/client.mjs';
import { integration, until } from './integration-fixture.js';

export type Trial = Awaited<ReturnType<typeof integration>>;
export type Client = ReturnType<typeof createClient>;
export const confirmation = {version:SENDER_CONFIRMATION.version,accepted:true,confirmedBy:'Sender'} as const;
export const signer = (email:string,name='Signer',order=1,key='one')=>({email,name,order,key});
export async function create(client:Client,documentId:string,signers:CreateSignatureRequestInput['signers'],send=true) {
  return client.createRequest({documentId,title:'Agreement',senderName:'Sender',signers,send,senderConfirmation:confirmation});
}
export async function completed(client:Client,id:string) {
  return until(async()=>{const request=await client.getRequest(id);return request.status==='completed'?request:undefined;});
}
export function emailed(f:Trial,email:string,page:'sign'|'files',after=0) {
  return until(()=>f.mail.slice(after).find(m=>m.to.email===email&&m.text.includes(`/${page}/`))?.text.match(new RegExp(`http://localhost:\\d+/${page}/[^\\s]+`))?.[0]);
}
export function linkCall(link:string,method='GET',suffix='',body?:unknown) {
  const url=new URL(link);
  return fetch(new URL('/link'+url.pathname+suffix,url.origin),{method,headers:{authorization:'Bearer '+new URLSearchParams(url.hash.slice(1)).get('t'),
    ...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
}
export async function open(link:string) {
  const response=await linkCall(link);expect(response.status).toBe(200);
  return SigningViewSchema.parse(await response.json());
}
export async function deliver(link:string,view:SigningView) {
  const response=await linkCall(link,'GET','/document');expect(response.status).toBe(200);
  expect(sha256(new Uint8Array(await response.arrayBuffer()))).toBe(view.documentSha256);
}
export function submit(link:string,view:SigningView,signature:SubmitSignatureInput['signature']={method:'typed',typedName:view.signerName}) {
  return linkCall(link,'POST','',{signature,consent:{version:view.consent.version,accepted:true},documentSha256:view.documentSha256,printedDate:view.printedDate});
}
export async function refused(response:Response,status:number,code:string) {
  expect(response.status).toBe(status);expect(await response.json()).toMatchObject({error:{code}});
}
// Standalone PNG fixture: a single dot or a visible diagonal line. No PDF engine internals.
export function drawing(dot=false) {
  const width=120,height=60;
  const raw=Buffer.alloc((width+1)*height,255);
  for(let y=0;y<height;y++){
    raw[y*(width+1)]=0;
    for(let x=0;x<width;x++)if(dot?(x===60&&y===30):(x>8&&x<112&&Math.abs(y-(15+x/4))<3))raw[y*(width+1)+1+x]=0;
  }
  const chunk=(name:string,data:Buffer)=>{
    const type=Buffer.from(name),length=Buffer.alloc(4),check=Buffer.alloc(4);
    length.writeUInt32BE(data.length);check.writeUInt32BE(crc32(Buffer.concat([type,data])));
    return Buffer.concat([length,type,data,check]);
  };
  const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
export function drawInput(png:Uint8Array):SubmitSignatureInput['signature'] {return {method:'drawn',imagePng:'data:image/png;base64,'+Buffer.from(png).toString('base64')};}
export const advanceMinutes=(minutes:number)=>vi.setSystemTime(Date.now()+minutes*60_000);
const run=promisify(execFile);
let build:Promise<unknown>|undefined;
/** Exercise the operator CLI through its actual executable. Command spellings are agreed at join. */
export async function operator(f:Trial,...args:string[]) {
  build??=run('pnpm',['build']);await build;
  const env={...process.env,...f.env,LINK_KEY:f.config.linkKey.toString('base64'),ADMIN_DATABASE_URL:f.db.adminUrl};
  const entry=args[0]==='retry-failed'?'dist/index.js':'dist/cli/index.js';
  if(args[0]!=='delete-request'&&args[0]!=='delete-document')return run(process.execPath,[entry,...args],{env});
  return new Promise<void>((resolve,reject)=>{
    const child=spawn(process.execPath,[entry,...args],{env,stdio:['pipe','pipe','pipe']});
    child.stdout.resume();let said='';child.stderr.on('data',chunk=>{said+=chunk;});child.once('error',reject);
    child.once('close',code=>code===0?resolve():reject(new Error('Deletion command failed with exit '+code+': '+said)));
    child.stdin.end(args[2]+'\n');
  });
}
