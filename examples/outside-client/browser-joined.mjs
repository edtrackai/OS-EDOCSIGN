import assert from 'node:assert/strict';
import {readFile, mkdir} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {PDFDocument} from 'pdf-lib';
import {createClient, sha256} from './client.mjs';
import {measurePdf} from './pdf-measurements.mjs';

const baseUrl=process.env.BASE_URL??'http://localhost:3000';
if(!process.env.API_KEY)throw new Error('API_KEY is required');
const mailUrl=process.env.MAIL_URL??'http://localhost:8025';
const client=createClient({baseUrl,apiKey:process.env.API_KEY});
const source=await PDFDocument.create();
source.addPage([612,792]).drawText('Please review this agreement',{x:40,y:700,size:24});
const document=await client.uploadPdf(await source.save(),'agreement.pdf');
const browser=await chromium.launch({...(process.env.CHROME_EXECUTABLE?{executablePath:process.env.CHROME_EXECUTABLE}:{channel:'chrome'}),headless:true});
const problems=[];
let failed=0;
async function until(fn){for(let i=0;i<120;i++){const result=await fn();if(result)return result;await delay(500);}throw Error('Timed out waiting for event');}
async function mail(id,kind){return until(async()=>{const {messages}=await (await fetch(mailUrl+'/api/v1/messages')).json();for(const m of messages){const {Text}=await (await fetch(mailUrl+'/api/v1/message/'+m.ID)).json();const link=Text?.match(new RegExp('http://localhost:[0-9]+/'+kind+'/'+id+'#t=[A-Za-z0-9_-]+'))?.[0];if(link)return link;}});}
async function request(label,placement={mode:'signature_page'},send=true){return client.createRequest({documentId:document.id,title:'Browser trial',senderName:'Sender',signers:[{key:'one',name:'Signer',email:label+'@example.com'}],placement,send,senderConfirmation:{version:'2026-12-31.v1',accepted:true,confirmedBy:'Sender'}});}
async function open(link){const page=await browser.newPage({viewport:{width:1280,height:800},acceptDownloads:true});page.setDefaultTimeout(15000);page.on('console',m=>{if(m.type()==='error')problems.push(m.text());});page.on('pageerror',e=>problems.push(e.message));await page.goto(link);return page;}
async function ready(page){await page.getByRole('button',{name:'More',exact:true}).click();const submit=page.getByRole('button',{name:'Sign document'});for(let i=0;i<5;i++){if(await submit.isEnabled())return;const zoom=page.getByRole('button',{name:'Zoom in'});if(await zoom.isEnabled())await zoom.click();await delay(400);}await until(()=>submit.isEnabled());}
async function completed(id){return until(async()=>{const r=await client.getRequest(id);return r.status==='completed'&&r;});}
async function files(id){const page=await open(await mail(id,'files'));const result={};for(const [kind,label] of [['sealed','Signed document (PDF)'],['certificate','Certificate (PDF)'],['proof','Proof (JSON)']]){const pending=page.waitForEvent('download');await page.getByRole('button',{name:'Download '+label,exact:true}).click();const download=await pending;result[kind]=await readFile(await download.path());assert.equal(sha256(result[kind]),sha256(await client.download(id,kind)));}await page.close();return result;}
async function sign(id,method){const page=await open(await mail(id,'sign'));await page.getByText('What will be added and recorded').waitFor();const date=(await page.getByText(/Printed signing date:/).textContent()).match(/[0-9]{4}-[0-9]{2}-[0-9]{2}/)[0];const preview=await page.getByRole('listitem').allTextContents();await page.getByLabel('Signature method').selectOption(method);if(method==='typed')await page.getByRole('textbox',{name:'Your name',exact:true}).fill('Signer');else{const canvas=page.locator('#drawing');await canvas.scrollIntoViewIfNeeded();const b=await canvas.boundingBox();await page.mouse.move(b.x+b.width*.15,b.y+b.height*.7);await page.mouse.down();await page.mouse.move(b.x+b.width*.4,b.y+b.height*.2,{steps:10});await page.mouse.move(b.x+b.width*.8,b.y+b.height*.7,{steps:10});await page.mouse.up();}await page.getByRole('checkbox').last().check();await ready(page);await page.getByRole('button',{name:'Sign document'}).click();await page.getByRole('heading',{name:/^(Signature recorded|Document completed)$/}).waitFor();await page.getByText(/^You signed on /).waitFor();await page.close();return {date,preview};}
async function journey(name,fn){try{await fn();console.log(name+' passed');}catch(e){failed++;console.error(name+' failed:',e);await mkdir('dist/browser-failures',{recursive:true});for(const [i,p] of browser.contexts().flatMap(c=>c.pages()).entries())await p.screenshot({path:`dist/browser-failures/${name}-${i}.png`,fullPage:true}).catch(()=>{});}}
try{
 await journey('typed-and-files',async()=>{const r=await request('typed');const {date,preview}=await sign(r.id,'typed');assert.ok(preview.some(line=>line.includes('A signature page will be added')));await completed(r.id);const f=await files(r.id);const sealed=await measurePdf(f.sealed);assert.equal(sealed.length,2);const text=sealed[1].texts.map(t=>t.text).join(' ');assert.ok(text.includes('Signer')&&text.includes(date));const cert=(await measurePdf(f.certificate)).flatMap(p=>p.texts.map(t=>t.text)).join(' ');assert.ok(cert.includes('Signer')&&cert.includes(date));});
 await journey('placement-and-drawing',async()=>{
   const record=await request('drawn',{mode:'fields',fields:[]},false);
   const page=await open((await client.createPlacementSession(record.id)).url);
   const boxes=[
     {type:'signature',x:60,y:150,width:180,height:80},
     {type:'name',x:60,y:250,width:180,height:32},
     {type:'date',x:60,y:300,width:180,height:32},
   ];
   for(const box of boxes){
     await page.getByLabel('Box type').selectOption(box.type);
     await page.getByRole('button',{name:'Add box to this page'}).click();
     for(const [label,value] of [['Left',box.x],['Top',box.y],['Width',box.width],['Height',box.height]]){
       const input=page.getByLabel(label+' (points)');
       await input.fill(String(value));
       await input.press('Tab');
     }
   }
   await page.getByRole('button',{name:'Save boxes'}).click();
   await page.getByRole('heading',{name:'Boxes saved'}).waitFor();
   await page.close();
   await client.sendRequest(record.id);
   const {date,preview}=await sign(record.id,'drawn');
   assert.ok(preview.some(line=>line.includes('page 1: name (yours): Signer')));
   assert.ok(preview.some(line=>line.includes('page 1: date (yours): '+date+' UTC')));
   assert.ok(!preview.some(line=>line.includes('A signature page will be added')));
   await completed(record.id);
   const sealed=await measurePdf(await client.download(record.id,'sealed'));
   assert.equal(sealed.length,1);
   assert.equal(sealed[0].images.length,1);
   const marks=[sealed[0].images[0],sealed[0].texts.find(t=>t.text==='Signer'),sealed[0].texts.find(t=>t.text===date+' UTC')];
   for(const [i,mark] of marks.entries()){
     assert.ok(mark,'Missing mark '+boxes[i].type);
     const [x,y,right,bottom]=mark.bounds,box=boxes[i];
     assert.ok(x>=box.x-2&&y>=box.y-2&&right<=box.x+box.width+2&&bottom<=box.y+box.height+2);
     console.log(box.type+' bounds',mark.bounds);
   }
 });
 await journey('decline',async()=>{const r=await request('decline');const p=await open(await mail(r.id,'sign'));await p.getByRole('button',{name:'Decline',exact:true}).click();await p.getByRole('button',{name:'Confirm decline'}).click();await p.getByRole('heading',{name:'Decline recorded'}).waitFor();assert.equal((await client.getRequest(r.id)).status,'declined');await p.close();});

 await journey('drawing-agreement',async()=>{
   const record=await request('short-drawing');
   const link=await mail(record.id,'sign');
   const page=await open(link);
   await page.getByLabel('Signature method').selectOption('typed');
   await page.getByRole('textbox',{name:'Your name',exact:true}).fill('Signer');
   await page.getByRole('checkbox').last().check();
   await ready(page);
   await page.getByLabel('Signature method').selectOption('drawn');
   const canvas=page.locator('#drawing');
   await canvas.scrollIntoViewIfNeeded();
   const box=await canvas.boundingBox();
   const submit=page.getByRole('button',{name:'Sign document'});
   // A tap is not a signature in either the page or service.
   await page.mouse.click(box.x+box.width/4,box.y+box.height/2);
   assert.equal(await submit.isEnabled(),false);
   // A continuous 25-pixel stroke exceeds the page's 20-pixel threshold,
   // but may still fail the PDF engine's minimum span at the smallest box.
   await page.mouse.move(box.x+box.width/4,box.y+box.height/2);
   await page.mouse.down();
   await page.mouse.move(box.x+box.width/4+25*box.width/600,box.y+box.height/2,{steps:5});
   await page.mouse.up();
   const acceptedByPage=await submit.isEnabled();
   const imagePng=await canvas.evaluate(node=>node.toDataURL('image/png'));
   const path=baseUrl+'/link'+new URL(link).pathname;
   const headers={Authorization:'Bearer '+new URLSearchParams(new URL(link).hash.slice(1)).get('t')};
   const view=await (await fetch(path,{headers})).json();
   const response=await fetch(path,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({signature:{method:'drawn',imagePng},consent:{version:view.consent.version,...(view.language?{language:view.language,wordsSha256:view.consent.wordsSha256}:{}),accepted:true},documentSha256:view.documentSha256,printedDate:view.printedDate})});
   console.log('Short stroke: page enabled',acceptedByPage,'service status',response.status);
   assert.equal(response.ok,acceptedByPage,'Page and service disagree on the short stroke');
   await page.close();
 });
 await journey('drawing-agreement-reverse',async()=>{
   const record=await request('separate-strokes');
   const link=await mail(record.id,'sign');
   const page=await open(link);
   await page.getByRole('textbox',{name:'Your name',exact:true}).fill('Signer');
   await page.getByRole('checkbox').last().check();
   await ready(page);
   await page.getByLabel('Signature method').selectOption('drawn');
   const canvas=page.locator('#drawing');
   await canvas.scrollIntoViewIfNeeded();
   const box=await canvas.boundingBox();
   for(const start of [100,250]){
     await page.mouse.move(box.x+start*box.width/600,box.y+box.height/2);
     await page.mouse.down();
     await page.mouse.move(box.x+(start+9)*box.width/600,box.y+box.height/2,{steps:3});
     await page.mouse.up();
   }
   const acceptedByPage=await page.getByRole('button',{name:'Sign document'}).isEnabled();
   const path=baseUrl+'/link'+new URL(link).pathname;
   const headers={Authorization:'Bearer '+new URLSearchParams(new URL(link).hash.slice(1)).get('t')};
   const view=await (await fetch(path,{headers})).json();
   const imagePng=await canvas.evaluate(node=>node.toDataURL('image/png'));
   const response=await fetch(path,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({signature:{method:'drawn',imagePng},consent:{version:view.consent.version,...(view.language?{language:view.language,wordsSha256:view.consent.wordsSha256}:{}),accepted:true},documentSha256:view.documentSha256,printedDate:view.printedDate})});
   console.log('Separate strokes: page enabled',acceptedByPage,'service status',response.status);
   assert.equal(response.ok,acceptedByPage,'Page and service disagree on separate strokes');
   await page.close();
 });
 assert.deepEqual(problems,[]);
}finally{await browser.close();}
assert.equal(failed,0);
