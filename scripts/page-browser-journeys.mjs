// Run against disposable requests on a running service. Supply a JSON file with
// typed, drawn, decline, placement and files page links, and optionally scan.
// Use fresh one-signer requests, an empty placement draft, and a completed files link.
// typedName supplies the typed signature; scan must have 200 scanned pages.
// Example: node scripts/page-browser-journeys.mjs chromium 136.0.7103.25 links.json android
// PLAYWRIGHT_MODULE can point to a pinned archived Playwright installation.
// Pass --real-service instead of links.json to create disposable requests through the API.
import { readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { PDFDocument } from 'pdf-lib';
import { createClient } from '../examples/outside-client/client.mjs';

const [engine, expectedVersion, linkFile, profile = 'desktop'] = process.argv.slice(2);
if (!['chromium','firefox','webkit'].includes(engine) || !expectedVersion || !linkFile || !['desktop','android','iphone'].includes(profile)) {
  throw new Error('Usage: page-browser-journeys.mjs browser version links.json|--real-service [desktop|android|iphone]');
}
const require = createRequire(import.meta.url);
const playwright = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const realMode=linkFile==='--real-service';
const tinyExample='Small print label '+('Example text that must be disclosed. '.repeat(7)).trim();
const paymentAmount='£9,999.99';
const baseUrl=process.env.BASE_URL??'http://localhost:3000';
const mailUrl=process.env.MAIL_URL??'http://localhost:8025';
async function emailLink(id,kind){
  for(let attempt=0;attempt<120;attempt++){
    const response=await fetch(mailUrl+'/api/v1/messages');
    if(response.ok){
      const {messages}=await response.json();
      for(const message of messages??[]){
        const detail=await fetch(mailUrl+'/api/v1/message/'+message.ID);
        if(!detail.ok)continue;
        const {Text}=await detail.json();
        for(const match of Text?.matchAll(/https?:\/\/[^\s<>"']+#t=[A-Za-z0-9_-]+/g)??[]){
          const url=new URL(match[0]);
          if(url.origin===new URL(baseUrl).origin&&url.pathname===`/${kind}/${id}`)return match[0];
        }
      }
    }
    await delay(500);
  }
  throw new Error('Timed out waiting for the '+kind+' email');
}
async function realLinks(){
  if(!process.env.API_KEY)throw new Error('API_KEY is required for the real service journeys');
  const client=createClient({baseUrl,apiKey:process.env.API_KEY});
  const pdf=await PDFDocument.create(),p=pdf.addPage([400,500]);
  p.drawText('Please review this agreement.',{x:20,y:450,size:24});
  p.drawText(paymentAmount,{x:20,y:435,size:1});
  p.drawText(tinyExample,{x:20,y:420,size:.01});
  const doc=await client.uploadPdf(await pdf.save(),'browser-trial.pdf');
  const prefix=randomUUID().slice(0,8);
  async function request(label,send=true,people){
    return client.createRequest({documentId:doc.id,title:'Browser trial',senderName:'Sender',signers:people??[{key:'one',name:'Signer',email:prefix+'-'+label+'@example.com'}],placement:send?{mode:'signature_page'}:{mode:'fields',fields:[]},send,senderConfirmation:{version:'2026-12-31.v1',accepted:true,confirmedBy:'Sender'}});
  }
  const typed=await request('typed');
  const drawn=await request('drawn');
  const decline=await request('decline');
  const placement=await request('placement',false);
  const uncertain=await request('uncertain');
  const cancelled=await request('cancelled',true,[{key:'one',name:'Signer',email:prefix+'-cancelled@example.com',order:1},{key:'two',name:'Second signer',email:prefix+'-later@example.com',order:2}]);
  const different=await request('different'),date=await request('date'),unsupported=await request('unsupported');
  return {client,cancelledId:cancelled.id,cancelled:await emailLink(cancelled.id,'sign'),differentId:different.id,different:await emailLink(different.id,'sign'),date:await emailLink(date.id,'sign'),unsupported:await emailLink(unsupported.id,'sign'),placementId:placement.id,uncertain:await emailLink(uncertain.id,'sign'),typed:await emailLink(typed.id,'sign'),drawn:await emailLink(drawn.id,'sign'),decline:await emailLink(decline.id,'sign'),placement:(await client.createPlacementSession(placement.id)).url,filesRequestId:typed.id};
}
const links = realMode?await realLinks():JSON.parse(await readFile(linkFile,'utf8'));
const device = profile === 'iphone' ? playwright.devices['iPhone 12 Mini'] : profile === 'android' ? playwright.devices['Galaxy S8'] : {};
const contextOptions = {...device, acceptDownloads:true};
if(profile==='desktop') contextOptions.viewport={width:1100,height:800};
const webkitProcesses = () => execFileSync('ps',['-eo','pid=,rss=,comm='],{encoding:'utf8'}).trim().split('\n').map(line=>line.trim().split(/\s+/)).filter(([, ,name])=>name?.startsWith('WebKitWebProces')||name==='WPEWebProcess');
const existingWebkitProcesses = engine==='webkit' ? new Set(webkitProcesses().map(([pid])=>pid)) : new Set();
const browser = await playwright[engine].launch({headless:true,...(engine==='chromium'?{args:['--no-sandbox'],...(process.env.CHROME_EXECUTABLE?{executablePath:process.env.CHROME_EXECUTABLE}:{})}:{})});
let context;
try {
  if (browser.version() !== expectedVersion) throw new Error(`Expected browser ${expectedVersion}, got ${browser.version()}`);
  context = await browser.newContext(contextOptions);
  const page = await context.newPage();
  page.setDefaultTimeout(60000);
  const cdp = engine==='chromium' ? await context.newCDPSession(page) : null;
  // The pinned WebKit build exposes native touch through its inspector protocol.
  const webkitTouch = profile==='iphone' && engine==='webkit' ? page._toImpl?.()?._delegate?._pageProxySession : null;
  if(profile==='iphone' && engine==='webkit' && !webkitTouch)throw new Error('This Playwright build does not expose the WebKit touch protocol');
  await page.addInitScript(()=>document.addEventListener('pointerdown',event=>{window.lastPointer={type:event.pointerType,trusted:event.isTrusted};}));
  if(cdp && profile==='android'){
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:150,downloadThroughput:125000,uploadThroughput:62500});
    await cdp.send('Emulation.setCPUThrottlingRate',{rate:4});
  }
  const button = name => page.getByRole('button',{name,exact:true}).first();
  async function open(key){
    if(typeof links[key]!=='string')throw new Error(`Missing ${key} link`);
    await page.goto(links[key]);
    await page.waitForURL(url=>!url.hash);
  }
  async function title(text){await page.getByRole('heading',{name:text,exact:true}).waitFor();}
  async function recorded(target=page){
    await target.getByRole('heading',{name:/^(Signature recorded|Document completed)$/}).waitFor();
    await target.getByText(/^You signed on /).waitFor();
  }
  function linkEndpoint(link){const u=new URL(link);return new URL('/link'+u.pathname,u.origin).href;}
  function linkHeaders(link){return {Authorization:'Bearer '+new URLSearchParams(new URL(link).hash.slice(1)).get('t')};}
  async function readSecond(target,link){
    await target.goto(link);const status=target.locator('section p[role=status]').first();
    await status.filter({hasText:/^Page \d+ of \d+\./}).waitFor();
    if((await status.textContent()).includes('Zoom in until'))await target.getByRole('button',{name:'Make text readable'}).click();
    await status.filter({hasText:'0 unread'}).waitFor();
    await target.getByRole('textbox',{name:'Your name',exact:true}).fill('Signer');await target.getByRole('checkbox').last().check();
  }
  async function waitForRedraw(box){
    for(let attempt=0;attempt<100;attempt++){if(!await box.evaluate(node=>node.isConnected))return;await delay(100);}
    throw Error('Timed out waiting for the placement redraw');
  }
  async function focused(locator){if(!await locator.evaluate(node=>node===document.activeElement))throw Error('Expected keyboard focus on the new state');}
  async function narrow(target=page){const before=target.viewportSize();await target.setViewportSize({width:320,height:800});if(await target.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth+1))throw Error('Horizontal overflow at 320px');if(before)await target.setViewportSize(before);}
  async function loaded(target=page){await target.locator('section p[role=status]').first().filter({hasText:/^Page \d+ of \d+\./}).waitFor();}
  async function read(target=page){
    const status=target.locator('section p[role=status]').first(),more=target.getByRole('button',{name:'More',exact:true});
    await loaded(target);if(await more.getAttribute('aria-expanded')==='false')await more.click();
    for(let count=0;count<3000;count++){
      await loaded(target);const before=await status.textContent();
      if(before.includes('0 unread'))return;
      if(before.includes('Zoom in until')){
        const zoom=target.getByRole('button',{name:'Make text readable',exact:true}).first();
        if(await zoom.getAttribute('aria-disabled')!=='true')await zoom.click();
        await status.filter({hasNotText:'Zoom in until'}).waitFor();
      }else await target.getByRole('button',{name:'Next unread page',exact:true}).first().click();
      await target.waitForTimeout(450);
    }
    throw new Error('Reading did not finish');
  }
  const consentControl=()=>page.locator('label').filter({has:page.locator('input[type=checkbox]')}).last().locator('input');
  async function agree(){
    const consent=consentControl();
    if(profile==='desktop')await consent.check();
    else if(!await consent.isChecked()){
      if(cdp&&profile==='android'){
        // Chromium's emulated touch sometimes ends without a click after a
        // rotation. Retry the actual touch on the label if the input did not
        // activate. Never set the consent state programmatically.
        for(let attempt=0;attempt<3;attempt++){
          await page.evaluate(()=>{window.lastPointer=null;});
          await (attempt===0?consent:consent.locator('..')).tap();
          for(let check=0;check<10;check++){
            if(await consent.isChecked()){
              const pointer=await page.evaluate(()=>window.lastPointer);
              if(pointer?.type!=='touch'||!pointer.trusted)throw Error('Consent did not receive a native touch');
              return;
            }
            await delay(100);
          }
        }
      }else await consent.locator('..').tap();
    }
    for(let attempt=0;attempt<50;attempt++){if(await consent.isChecked())return;await page.waitForTimeout(100);}
    throw new Error('Consent checkbox did not change state after '+(await page.getByLabel('Signature method').inputValue())+' signature');
  }
  async function freshConsent(){
    if(await consentControl().isChecked()||await button('Sign document').isEnabled())throw Error('Reload restored agreement');
  }
  async function noDraft(){
    if(await page.evaluate(()=>Object.keys(sessionStorage).some(key=>key.startsWith('osedocsign:signature-draft:'+location.pathname+':'))))throw Error('Finished signature draft remained in the tab');
  }
  async function stroke(points,rotate=false){
    const [first,...rest]=points;
    if((cdp && profile==='android')||webkitTouch){
      const touch=async(type,p)=>{
        if(webkitTouch)return webkitTouch.send('Input.dispatchTouchEvent',{type,touchPoints:p?[{x:Math.round(p.x),y:Math.round(p.y),id:1}]:[]});
        return cdp.send('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'||type==='touchCancel'?[]:[{x:p.x,y:p.y}]});
      };
      await touch('touchStart',first);await touch('touchMove',rest[0]);
      if(rotate){
        const before=await page.locator('#drawing').evaluate(c=>c.toDataURL());
        // Rotation interrupts the active Android touch instead of completing a gesture.
        await turn();await touch(cdp&&profile==='android'?'touchCancel':'touchEnd',rest[0]);
        if(await page.locator('#drawing').evaluate(c=>c.toDataURL())!==before)throw new Error('Drawing pixels changed during orientation change');
      }else{
        for(const p of rest.slice(1))await touch('touchMove',p);
        await touch('touchEnd',rest.at(-1));
      }
      const pointer=await page.evaluate(()=>window.lastPointer);
      if(pointer?.type!=='touch'||!pointer.trusted)throw new Error('Native touch pointer event was not received');
    }else{
      await page.mouse.move(first.x,first.y);await page.mouse.down();await page.mouse.move(rest[0].x,rest[0].y,{steps:5});
      for(const p of rest.slice(1))await page.mouse.move(p.x,p.y,{steps:5});
      await page.mouse.up();
    }
  }
  async function turn(){const {width,height}=page.viewportSize();await page.setViewportSize({width:height,height:width});}
  async function canvasPoints(){const canvas=page.locator('#drawing');await canvas.scrollIntoViewIfNeeded();const b=await canvas.boundingBox();return [ [.1,.3],[.3,.7],[.5,.2],[.7,.7],[.9,.3]].map(([x,y])=>({x:b.x+b.width*x,y:b.y+b.height*y}));}
  async function checkSmallText(target){
    await read(target);
    const disclosure=target.locator('.small-text');
    await disclosure.getByRole('heading',{name:'Text too small to read at this zoom'}).waitFor();
    const text=await disclosure.locator('p').innerText();
    if(!text.includes(paymentAmount)||!text.includes(tinyExample))throw Error('Unreadable text was not disclosed in full');
    const beforeSignature=await disclosure.evaluate(node=>Boolean(node.compareDocumentPosition(Array.from(document.querySelectorAll('h2')).find(h=>h.textContent==='Your signature'))&Node.DOCUMENT_POSITION_FOLLOWING));
    if(!beforeSignature)throw Error('Small text comes after the signature in reading order');
    const density=await target.locator('.page').evaluate(node=>node.getBoundingClientRect().width/400);
    if(density>=12)throw Error('The payment amount was already readable on the page');
  }
  if(realMode&&engine==='chromium'&&profile==='desktop'){
    for(const width of [320,1280]){
      const probe=await context.newPage();
      try{
        await probe.setViewportSize({width,height:800});await probe.goto(links.typed);await checkSmallText(probe);
        console.log('Full small-text disclosure with 0 unread at '+width+'px passed');
      }finally{await probe.close();}
    }
  }
  await open('typed');await loaded();
  if(realMode)await checkSmallText(page);
  const typedName=links.typedName||'Signer';
  const nameInput=page.getByRole('textbox',{name:'Your name',exact:true});
  await read();await nameInput.fill(typedName);
  const confirmation=page.getByRole('checkbox',{name:/^I confirm that the typed signature differs from the name on this invitation/});
  if(await confirmation.isVisible())await confirmation.check();
  await agree();await page.reload();await loaded();
  if(await nameInput.inputValue()!==typedName)throw Error('Typed signature lost on reload');
  await freshConsent();await read();
  await page.goto('about:blank');await page.goBack();await loaded();
  if(await nameInput.inputValue()!==typedName)throw Error('Typed signature lost on Back');await freshConsent();
  if(await confirmation.isVisible())await confirmation.check();
  await agree();await button('Sign document').click();await recorded();await noDraft();
  await page.reload();await recorded();console.log('Typed signature and confirmed reload passed');
  await open('drawn');await read();await page.getByRole('combobox',{name:'Signature method'}).selectOption('drawn');
  if(profile!=='desktop'){
    await stroke(await canvasPoints(),true);
    const feedback=page.getByText('Your drawing is still here.',{exact:false});await feedback.waitFor();
    const ink=await page.locator('#drawing').evaluate(c=>c.getContext('2d').getImageData(0,0,c.width,c.height).data.some((v,i)=>i%4===3&&v>0));
    if(!ink)throw new Error('Drawing lost during orientation change');
  }
  await stroke(await canvasPoints());await agree();
  const drawingHash=()=>page.locator('#drawing').evaluate(async c=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',c.getContext('2d').getImageData(0,0,c.width,c.height).data))).join(','));
  const drawingBefore=await drawingHash();
  await page.reload();await loaded();
  if(await page.getByRole('combobox',{name:'Signature method'}).inputValue()!=='drawn')throw Error('Drawn method lost on reload');
  if(await drawingHash()!==drawingBefore)throw Error('Drawing pixels changed on reload');
  await freshConsent();await read();await agree();await button('Sign document').click();await recorded();await noDraft();console.log('Drawn signature and draft reload passed');
  await open('decline');await loaded();await nameInput.fill('Signer');await button('Decline').click();await page.getByRole('textbox',{name:'Reason (optional)'}).fill('Example reason');await button('Confirm decline').click();await title('Decline recorded');await noDraft();console.log('Decline passed');
  let otherPlacement,takePlacement;
  if(realMode){otherPlacement=await context.newPage();await otherPlacement.goto(links.placement);await otherPlacement.getByRole('button',{name:'Add box to this page'}).waitFor();takePlacement=await context.newPage();await takePlacement.goto(links.placement);await takePlacement.getByRole('button',{name:'Add box to this page'}).waitFor();}
  await open('placement');await loaded();
  if(realMode){await button('Save boxes').click();await page.getByRole('alert').filter({hasText:'Add a signature box for Signer'}).waitFor();}
  await button('Add box to this page').click();
  const left=page.getByRole('spinbutton',{name:'Left (points)',exact:true});const initial=Number(await left.inputValue());
  const handle=page.locator('.move-handle');await handle.scrollIntoViewIfNeeded();const b=await handle.boundingBox();
  await stroke([{x:b.x+b.width/2,y:b.y+b.height/2},{x:b.x+b.width/2+15,y:b.y+b.height/2+10},{x:b.x+b.width/2+25,y:b.y+b.height/2+15}]);
  if(Number(await left.inputValue())===initial)throw new Error('Placement dragging did not move the box');
  if(realMode){
    const edits=[['Left',54],['Top',63],['Width',150],['Height',48]];
    for(const [label,value] of edits){
      const input=page.getByRole('spinbutton',{name:label+' (points)',exact:true});
      await input.fill(String(value));const previousBox=await page.locator('.box.selected').elementHandle();
      const size=page.viewportSize();await page.setViewportSize({width:size.width===320?340:320,height:size.height});
      await waitForRedraw(previousBox);
      if(Number(await input.inputValue())!==value)throw Error(label+' was lost during drawing');
      await input.press('Tab');if(Number(await input.inputValue())!==value)throw Error(label+' was lost when confirmed');
    }
    const width=page.getByRole('spinbutton',{name:'Width (points)',exact:true});await width.fill('20');await width.press('Tab');
    if(Number(await width.inputValue())<60)throw Error('Signature box shrank below its minimum');
    const height=page.getByRole('spinbutton',{name:'Height (points)',exact:true});
    await height.fill('50');const previousBox=await page.locator('.box.selected').elementHandle();
    await page.setViewportSize({width:321,height:page.viewportSize().height});await waitForRedraw(previousBox);
    if(Number(await height.inputValue())!==50)throw Error('Height was lost before saving');
    const endpoint=linkEndpoint(links.placement);let issueTest=true;
    const intercept=async route=>{
      if(route.request().method()!=='PUT'||!issueTest)return route.continue();
      issueTest=false;const payload=route.request().postDataJSON();const box=payload.placement.fields[0];
      if(box.x!==54||box.y!==63||box.width!==60||box.height!==50)throw Error('Confirmed placement values were not sent');box.width=20;
      const response=await route.fetch({postData:payload});if(response.status()!==400)throw Error('The real service did not refuse the undersized box');await route.fulfill({response});
    };
    await page.route(endpoint,intercept);await button('Save boxes').click();
    await page.getByRole('alert').filter({hasText:'Box 1, Signer'}).filter({hasText:'Box width must be at least 60 points'}).waitFor();
    await narrow();console.log('All four coordinate edits survived redraw and confirmation; direct save and precise box issue passed');
    await otherPlacement.getByRole('button',{name:'Add box to this page'}).click();const otherLeft=otherPlacement.getByRole('spinbutton',{name:'Left (points)',exact:true});await otherLeft.fill('80');
    await takePlacement.getByRole('button',{name:'Add box to this page'}).click();
  }
  await button('Save boxes').click();await title('Boxes saved');
  if(realMode){const {placement}=await links.client.getRequest(links.placementId),box=placement.fields[0];if(box.x!==54||box.y!==63||box.width!==60||box.height!==50)throw Error('The real service saved different coordinate values');}
  console.log('Placement passed');
  if(otherPlacement){
    await otherPlacement.getByRole('button',{name:'Save boxes'}).press('Enter');
    const conflictHeading=otherPlacement.getByRole('heading',{name:'Boxes changed in another window'});await conflictHeading.waitFor();await focused(conflictHeading);
    await otherPlacement.getByRole('heading',{name:'Saved boxes',exact:true}).waitFor();await otherPlacement.getByRole('heading',{name:'Your unsaved boxes',exact:true}).waitFor();
    await narrow(otherPlacement);
    const choose=otherPlacement.getByRole('button',{name:'Keep mine and save over the new revision'});await choose.focus();await choose.press('Enter');await otherPlacement.getByRole('heading',{name:'Boxes saved'}).waitFor();
    const latest=await links.client.getRequest(links.placementId);if(latest.placement.fields[0].x!==80)throw Error('Explicit placement revision choice did not save the draft');
    await takePlacement.getByRole('button',{name:'Save boxes'}).click();await takePlacement.getByRole('heading',{name:'Boxes changed in another window'}).waitFor();
    await takePlacement.getByRole('button',{name:'Take the saved boxes'}).click();await takePlacement.getByRole('combobox',{name:'Choose a box to edit'}).selectOption('0');
    if(Number(await takePlacement.getByRole('spinbutton',{name:'Left (points)',exact:true}).inputValue())!==80)throw Error('Taking the saved version did not restore the saved box');
    await takePlacement.close();await otherPlacement.close();console.log('Finding 3: stale placement tabs and both explicit revision choices passed');
  }
  if(realMode)links.files=await emailLink(links.filesRequestId,'files');
  await open('files');
  for(const name of ['Signed document (PDF)','Certificate (PDF)','Proof (JSON)']){
    const downloaded=page.waitForEvent('download');await button('Download '+name).click();const file=await downloaded;
    if((await stat(await file.path())).size===0)throw new Error('Empty downloaded file');
  }
  console.log('Three signed files passed');
  if(links.uncertain){
    const second=await context.newPage();await readSecond(second,links.uncertain);
    await open('uncertain');await read();await nameInput.fill('Signer');await agree();
    const link=new URL(links.uncertain),endpoint=new URL('/link'+link.pathname,link.origin).href;
    let accept,fail,release,finishIntercept,intercepted=false;
    const accepted=new Promise((resolve,reject)=>{accept=resolve;fail=reject;});
    const held=new Promise(resolve=>{release=resolve;});
    const interceptDone=new Promise(resolve=>{finishIntercept=resolve;});
    const intercept=async route=>{
      if(route.request().method()!=='POST')return route.continue();
      intercepted=true;
      try{
        const response=await route.fetch();
        if(response.status()!==204)throw Error('Real service did not accept the interrupted submission');
        accept();await held;
      }catch(error){fail(error);}
      finally{await route.abort().catch(()=>{});finishIntercept();}
    };
    await page.route(endpoint,intercept);
    try{
      await button('Sign document').click();
      await Promise.race([accepted,delay(60000,undefined,{ref:false}).then(()=>{throw Error('Timed out waiting for accepted signature');})]);
      await page.reload();await recorded();
      await noDraft();await second.getByRole('button',{name:'Sign document'}).click();await recorded(second);await second.close();
      console.log('Finding 1: accepted response interrupted and duplicate second-tab submission both reconciled');
    }finally{
      release();if(intercepted)await interceptDone;
      // The route is scoped to this disposable request and closes with the context.
    }
  }
  if(realMode){
    await open('cancelled');await read();await nameInput.fill('Signer');await agree();await button('Sign document').click();await recorded();
    await links.client.voidRequest(links.cancelledId,'Example cancellation');await page.reload();await title('Request cancelled');await page.getByText(/You signed on.*The request was cancelled.*Contact the sender for more information/).waitFor();await narrow();console.log('Finding 2: cancelled request reconciled after signing');
    const closed=await context.newPage();await closed.goto(links.different);await closed.getByRole('textbox',{name:'Your name',exact:true}).fill('Closed tab name');await closed.close();
    const reopened=await context.newPage();await reopened.goto(links.different);await reopened.locator('section p[role=status]').first().filter({hasText:/^Page \d+ of \d+\./}).waitFor();if(await reopened.getByRole('textbox',{name:'Your name',exact:true}).inputValue())throw Error('A closed tab retained its signature draft');await reopened.close();console.log('Finding 5: reload and Back retained drafts; closed tab discarded them');
    await open('different');await read();await nameInput.fill('Another signer');
    const differentView=await (await fetch(linkEndpoint(links.different),{headers:linkHeaders(links.different)})).json();
    await page.getByText(differentView.nameDifferenceStatement,{exact:true}).waitFor();await page.getByRole('checkbox',{name:differentView.nameDifferenceStatement,exact:true}).check();await agree();await button('Sign document').click();await recorded();
    const evidence=await links.client.evidence(links.differentId);const events=Array.isArray(evidence)?evidence:evidence.data??evidence.events;
    if(!events.some(e=>e.type==='signed'&&e.signature?.nameDifferenceStatement===differentView.nameDifferenceStatement))throw Error('Service did not record the displayed name acknowledgement');
    console.log('Finding 6: exact service wording recorded in evidence');
    const dateEndpoint=linkEndpoint(links.date);let stale=true,oldDate,newDate;
    await page.route(dateEndpoint,async route=>{if(route.request().method()!=='GET'||!stale)return route.continue();stale=false;const response=await route.fetch(),view=await response.json();newDate=view.printedDate;oldDate='2000-01-01 UTC';view.printedDate=oldDate;await route.fulfill({response,json:view});});
    await open('date');await read();await nameInput.fill('Signer');await agree();await button('Sign document').click();
    const dateNotice=page.getByRole('alert').filter({hasText:'The printed date changed'}).filter({hasText:oldDate}).filter({hasText:newDate});await dateNotice.waitFor();await focused(dateNotice);
    if(await nameInput.inputValue()!=='Signer')throw Error('Date refresh lost typed name');await narrow();await button('Sign document').focus();await button('Sign document').press('Enter');await recorded();console.log('Finding 11: service rejected stale displayed date and a second press succeeded');
    await open('unsupported');await read();await nameInput.fill('姓名');await page.getByRole('checkbox',{name:/typed signature differs/}).check();await agree();await button('Sign document').click();
    await page.getByRole('status').filter({hasText:'Your typed name cannot be printed'}).waitFor();await focused(page.getByRole('combobox',{name:'Signature method'}));if(await page.getByRole('combobox',{name:'Signature method'}).inputValue()!=='drawn'||await page.locator('input[aria-describedby=typed-issue]').inputValue()!=='姓名')throw Error('Unsupported typed name was not retained when switching to drawing');
    await narrow();await stroke(await canvasPoints());await agree();await button('Sign document').click();await recorded();console.log('Unsupported letters: drawing opened, typed name retained and drawn signature accepted');
  }
  if(links.scan){
    await open('scan');await loaded();let peak=0,highWater=0;
    async function processMemory(pid,rss){
      peak=Math.max(peak,Number(rss));
      try{const status=await readFile('/proc/'+pid+'/status','utf8');const value=status.match(/^VmHWM:\s+(\d+)/m);if(value)highWater=Math.max(highWater,Number(value[1]));}catch{}
    }
    const browserSession=engine==='chromium'?await browser.newBrowserCDPSession():null;
    async function memory(){
      if(engine==='webkit'){for(const [pid,rss] of webkitProcesses())if(!existingWebkitProcesses.has(pid))await processMemory(pid,rss);return;}
      if(!browserSession)return;
      const {processInfo}=await browserSession.send('SystemInfo.getProcessInfo');
      for(const p of processInfo.filter(p=>p.type==='renderer')){
        try{await processMemory(p.id,execFileSync('ps',['-o','rss=','-p',String(p.id)],{encoding:'utf8'}).trim());}catch{}
      }
    }
    const status=page.locator('section p[role=status]').first();
    for(let n=1;n<=200;n++){
      await status.filter({hasText:new RegExp(`^Page ${n} of 200\\.`)}).waitFor();await memory();
      if(n%25===0)console.log(`Scanned pages displayed ${n}/200`);
      if(n<200)await button('Next page').click();
    }
    console.log(`200 scanned pages displayed${browserSession||engine==='webkit'?`; highest sampled page-process RSS ${peak} KiB; kernel high-water RSS ${highWater||'unavailable'} KiB`:''}`);
  }
} catch(error) {
  // Do not print link fragments in tool or CI output.
  console.error(String(error.message).replace(/#[^\s"']+/g,'#[redacted]'));
  process.exitCode=1;
} finally {await context?.close();await browser.close();}
