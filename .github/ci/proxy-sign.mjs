import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { PDFDocument } from 'pdf-lib';
import { createClient, signFromLink, sha256 } from '../../examples/outside-client/client.mjs';

const baseUrl = process.env.BASE_URL;
const client = createClient({ baseUrl, apiKey: process.env.API_KEY });
const pdf = await PDFDocument.create();
pdf.addPage().drawText('Proxy signing trial');
const document = await client.uploadPdf(await pdf.save(), 'proxy.pdf');
const request = await client.createRequest({
  documentId: document.id, title: 'Proxy trial', senderName: 'Sender',
  signers: [{key:'one',name:'Signer',email:'proxy@example.com'}],
  senderConfirmation:{version:'2026-12-31.v1',accepted:true,confirmedBy:'Sender'},
});
async function until(read) {
  for(let attempt=0;attempt<90;attempt++){
    const result=await read();
    if(result)return result;
    await delay(500);
  }
  throw new Error('Proxy signing trial timed out');
}
const invitation=await until(async()=>{
  const response=await fetch('http://127.0.0.1:8025/api/v1/messages');
  if(!response.ok)return;
  for(const message of (await response.json()).messages??[]){
    const detail=await fetch('http://127.0.0.1:8025/api/v1/message/'+message.ID);
    if(!detail.ok)continue;
    const link=(await detail.json()).Text?.match(/https:\/\/localhost\/sign\/[^\s<>"']+#t=[A-Za-z0-9_-]+/)?.[0];
    if(link&&new URL(link).pathname.endsWith(request.id))return link;
  }
});
assert.equal(new URL(invitation).origin,baseUrl);
await signFromLink(invitation);
const completed=await until(async()=>{
  const value=await client.getRequest(request.id);
  return value.status==='completed'?value:undefined;
});
for(const file of ['sealed','certificate','proof'])assert.equal(sha256(await client.download(request.id,file)),completed.hashes[file]);
console.log('Verified signing and completed files through the locally trusted HTTPS proxy');
