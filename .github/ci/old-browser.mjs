import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PDFDocument } from 'pdf-lib';
import { createClient, sha256 } from '../../examples/outside-client/client.mjs';

const base = 'http://localhost:3000', mail = 'http://localhost:8025';
const cli = (...args) => execFileSync('docker',['compose','exec','-T','app','node','dist/index.js',...args],{encoding:'utf8'}).trim();
const account=cli('create-account','Archived browser trial');
const apiKey=JSON.parse(cli('create-key',account,'Archived browser trial','documents:write,documents:read,requests:write,requests:read')).plaintext;
const client=createClient({baseUrl:base,apiKey});
const directory=await mkdtemp(join(tmpdir(),'esign-browser-'));
const probe=createServer();
await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));
const port=probe.address().port;
await new Promise(resolve=>probe.close(resolve));
const chrome=process.env.OLD_BROWSER==='chrome';
assert.ok(chrome||process.env.OLD_BROWSER==='firefox');
const driver=spawn(process.env.OLD_BROWSER_DRIVER,chrome?['--port='+port,'--allowed-ips=127.0.0.1']:['--port',String(port),'--host','127.0.0.1'],{stdio:'ignore'});
const driverUrl='http://127.0.0.1:'+port;
let session;
async function until(description,read){
  for(let i=0;i<120;i++){
    const result=await read();
    if(result)return result;
    await delay(500);
  }
  throw new Error('Timed out: '+description);
}
async function command(method,path,body){
  const response=await fetch(driverUrl+path,{method,headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const {value}=await response.json();
  if(!response.ok)throw new Error('WebDriver '+method+' '+path.replace(/\/session\/[^/]+/,'/session')+' failed: '+value?.error);
  return value;
}
const call=(method,path,body)=>command(method,'/session/'+session+path,body);
const script=(script,args=[])=>call('POST','/execute/sync',{script,args});
async function element(description,selector){
  return until(description,async()=> (await script('return '+selector))||undefined);
}
async function click(description,selector){
  const found=await element(description,selector);
  const id=found['element-6066-11e4-a52e-4f735466cecf'];
  // Like a person, who scrolls until the bar at the bottom no longer lies over it. The driver clicks wherever it is on the screen.
  await script('arguments[0].scrollIntoView({block:"center"})',[found]);
  await call('POST','/element/'+id+'/click',{});
}
const button=label=>'Array.from(document.querySelectorAll("button,a")).find(e=>e.getClientRects().length&&!e.disabled&&e.textContent.trim()==='+JSON.stringify(label)+')';
async function navigate(url){
  assert.equal(new URL(url).origin,base);
  await call('POST','/url',{url});
}
async function invitation(kind,id){
  return until(kind+' invitation',async()=>{
    const response=await fetch(mail+'/api/v1/messages');
    if(!response.ok)return;
    for(const message of (await response.json()).messages??[]){
      const detail=await fetch(mail+'/api/v1/message/'+message.ID);
      if(!detail.ok)continue;
      const matches=(await detail.json()).Text?.match(/http:\/\/localhost:3000\/(?:sign|files)\/[^\s<>"']+#t=[A-Za-z0-9_-]+/g)??[];
      for(const link of matches)if(new URL(link).pathname==='/'+kind+'/'+id)return link;
    }
  });
}
try{
  await until('driver ready',async()=>{try{return (await fetch(driverUrl+'/status')).ok;}catch{return false;}});
  const options=chrome?{
    browserName:'chrome','goog:chromeOptions':{binary:process.env.OLD_BROWSER_BINARY,args:['--headless=new','--no-sandbox','--disable-dev-shm-usage'],prefs:{'download.default_directory':directory,'download.prompt_for_download':false,'plugins.always_open_pdf_externally':true}}
  }:{
    browserName:'firefox','moz:firefoxOptions':{binary:process.env.OLD_BROWSER_BINARY,args:['-headless'],prefs:{'browser.download.folderList':2,'browser.download.dir':directory,'browser.download.useDownloadDir':true,'browser.helperApps.neverAsk.saveToDisk':'application/pdf,application/json,application/octet-stream','pdfjs.disabled':true}}
  };
  session=(await command('POST','/session',{capabilities:{alwaysMatch:options}})).sessionId;
  assert.ok(session);
  const pdf=await PDFDocument.create();
  pdf.addPage().drawText('Archived browser signing trial');
  const document=await client.uploadPdf(await pdf.save(),'browser.pdf');
  const request=await client.createRequest({documentId:document.id,title:'Archived browser trial',senderName:'Sender',send:false,
    signers:[{key:'one',name:'Signer',email:'archived@example.com'}],
    senderConfirmation:{version:'2026-12-31.v1',accepted:true,confirmedBy:'Sender'}});
  await navigate((await client.createPlacementSession(request.id)).url);
  await click('add signature box',button('Add box to this page'));
  await click('save boxes',button('Save boxes'));
  await until('saved placement',async()=> (await client.getRequest(request.id)).placement.mode==='fields');
  await client.sendRequest(request.id);
  await navigate(await invitation('sign',request.id));
  const name=await element('name field','document.querySelector("input[autocomplete=name]")');
  const nameId=name['element-6066-11e4-a52e-4f735466cecf'];
  await call('POST','/element/'+nameId+'/clear',{});
  await call('POST','/element/'+nameId+'/value',{text:'Signer'});
  await click('signature consent','Array.from(document.querySelectorAll("input[type=checkbox]")).find(e=>e.getClientRects().length&&!e.checked)');
  await click('zoom and other rare buttons',button('More'));
  for(let attempt=0;attempt<5;attempt++){
    if(await script('return Boolean('+button('Sign document')+')'))break;
    if(await script('return Boolean('+button('Zoom in')+')'))await click('zoom',button('Zoom in'));
    await delay(400);
  }
  await click('submit signature',button('Sign document'));
  const completed=await until('completed request',async()=>{
    const value=await client.getRequest(request.id);
    return value.status==='completed'?value:undefined;
  });
  await navigate(await invitation('files',request.id));
  for(const [file,pattern] of [['sealed','signed|sealed'],['certificate','certificate'],['proof','proof']]){
    const selector='Array.from(document.querySelectorAll("button,a")).find(e=>e.getClientRects().length&&!e.disabled&&new RegExp('+JSON.stringify(pattern)+',"i").test(e.textContent))';
    await click('download '+file,selector);
    await until('verified '+file,async()=>{
      for(const name of await readdir(directory)){
        if(/\.(part|crdownload)$/.test(name))continue;
        if(sha256(await readFile(join(directory,name)))===completed.hashes[file])return true;
      }
    });
  }
  console.log('Archived '+process.env.OLD_BROWSER+' placement, signing and files downloads verified');
}finally{
  if(session)await call('DELETE','',undefined).catch(()=>{});
  if(driver.exitCode===null&&driver.signalCode===null){
    const exited=once(driver,'exit');driver.kill();await exited;
  }
  await rm(directory,{recursive:true,force:true});
}
