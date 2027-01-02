import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { PDFDocument } from 'pdf-lib';
import { createClient, sha256 } from './client.mjs';
import { filledForm } from './filled-form.mjs';
import { measurePdf, assertImagePosition, assertTextPosition, assertUnchangedPage, assertPageGeometry } from './pdf-measurements.mjs';

const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
const mailUrl = process.env.MAIL_URL ?? 'http://localhost:8025';
const cli = (...args) => execFileSync('docker', ['compose', 'exec', '-T', 'app', 'node', 'dist/index.js', ...args], { encoding: 'utf8' }).trim();
const apiKey = process.env.API_KEY ?? (() => {
  const account = cli('create-account', 'Browser trial');
  return JSON.parse(cli('create-key', account, 'Browser trial', 'documents:write,documents:read,requests:write,requests:read')).plaintext;
})();
const client = createClient({ baseUrl, apiKey });
const document = await client.uploadPdf(await filledForm(), 'filled-form.pdf');

async function until(read) {
  for (let attempt = 0; attempt < 90; attempt++) {
    const result = await read();
    if (result) return result;
    await delay(500);
  }
  throw new Error('Timed out waiting for the browser trial');
}

async function request(label, placement = { mode: 'signature_page' }, send = true, documentId = document.id) {
  return client.createRequest({
    documentId, title: 'Browser trial', senderName: 'Sender',
    signers: [{ key: 'signer', name: 'Signer', email: `${label}@example.com` }],
    placement, send,
    senderConfirmation: { version: '2026-12-31.v1', accepted: true, confirmedBy: 'Sender' },
  });
}

async function invitation(id, previous) {
  return until(async () => {
    const response = await fetch(mailUrl + '/api/v1/messages');
    assert.equal(response.ok, true);
    const { messages } = await response.json();
    for (const message of messages ?? []) {
      const detail = await fetch(`${mailUrl}/api/v1/message/${message.ID}`);
      if (!detail.ok) continue;
      const { Text } = await detail.json();
      const link = Text?.match(/http:\/\/localhost:\d+\/sign\/[^\s<>"']+#t=[A-Za-z0-9_-]+/)?.[0];
      if (link && link !== previous && new URL(link).pathname.endsWith(id)) return link;
    }
  });
}

async function status(id, expected) {
  return until(async () => {
    const current = await client.getRequest(id);
    return current.status === expected ? current : undefined;
  });
}

const browser = await chromium.launch({ ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : { channel: 'chrome' }), headless: true });
const pages = [];
const problems = [];
const expectedResponses=[];
const screenshots = 'dist/browser-failures';

async function open(link, width = 1280, expectedFailures = [], prepare = async () => {}) {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  pages.push(page);
  page.setDefaultTimeout(15_000);
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const path = message.location().url ? new URL(message.location().url).pathname : 'unknown';
    // Chromium reports a deliberately refused HTTP request as a resource error.
    // Only the exact response asserted by the test is expected; console.error
    // from application code and all other resource errors still fail the trial.
    const expected = [...expectedFailures,...expectedResponses].find(failure => failure.path === path &&
      message.text() === 'Failed to load resource: the server responded with a status of ' + failure.statusText);
    if (expected) return;
    problems.push('Browser console error: ' + message.text() + ' at ' + path);
  });
  page.on('pageerror', () => problems.push('Uncaught browser error'));
  await page.exposeFunction('reportTrialCspViolation', () => problems.push('Content-Security-Policy violation'));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', () => globalThis.reportTrialCspViolation());
  });
  const responses = expectedFailures.filter(failure => failure.method === 'GET').map(failure => ({
    failure, pending: page.waitForResponse(response => new URL(response.url()).pathname === failure.path && response.request().method() === 'GET')
  }));
  await prepare(page);
  await page.goto(link);
  for (const {failure,pending} of responses) {
    const response = await pending;
    assert.equal(response.status(), failure.status ?? 404);
    assert.equal((await response.json()).error.code, failure.code ?? 'link_invalid');
  }
  return page;
}

async function readCurrent(page, remaining) {
  const status = page.locator('section p[role=status]').first(), more = page.getByRole('button',{name:'More',exact:true});
  if(await more.getAttribute('aria-expanded')==='false')await more.click();
  await status.filter({hasText:/^Page \d+ of \d+\./}).waitFor();
  for(let attempt=0;attempt<20;attempt++){
    const text=await status.textContent();
    if(text.includes(remaining+' unread.')&&!text.includes('Zoom in until'))return;
    if(text.includes('Zoom in until')){
      const zoom=page.getByRole('button',{name:'Zoom in',exact:true}).first();
      assert.notEqual(await zoom.getAttribute('aria-disabled'),'true','Page cannot be read at maximum zoom');
      await zoom.click();
    }
    await delay(400);
  }
  throw new Error('Page reading progress did not reach '+remaining+' unread');
}

async function draw(page, canvas) {
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.7);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.2, { steps: 8 });
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.7, { steps: 8 });
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.3, { steps: 8 });
  await page.mouse.up();
}

async function sign(label, method, width) {
  const record = await request(label);
  const page = await open(await invitation(record.id), width);
  await page.getByRole('img', { name: 'Document page 1' }).waitFor();
  await page.getByText('Read page text', {exact:true}).click();
  await page.locator('details').filter({hasText:'Read page text'}).getByText(/Filled value 42/).waitFor();
  await page.getByLabel('Signature method').selectOption(method);
  if (method === 'typed') await page.getByRole('textbox', { name: 'Your name', exact: true }).fill('Signer');
  else await draw(page, page.locator('#drawing'));
  await page.getByRole('checkbox').last().check();
  await readCurrent(page,0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Signing page overflows horizontally before submitting');
  await page.getByRole('button', { name: 'Sign document' }).click();
  await status(record.id, 'completed');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Signing page overflows horizontally');
}

async function place(label, keyboard) {
  const record = await request(label, { mode: 'fields', fields: [] }, false);
  const session = await client.createPlacementSession(record.id);
  const page = await open(session.url);
  const add = page.getByRole('button', { name: 'Add box to this page' });
  const left = page.getByLabel('Left (points)');
  const top = page.getByLabel('Top (points)');
  let moved;
  if (keyboard) {
    await until(async () => await add.isEnabled() ? true : undefined);
    await add.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('42');
    await page.keyboard.press('Tab');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('52');
    await page.keyboard.press('Tab');
    assert.equal(await left.inputValue(), '42');
    assert.equal(await top.inputValue(), '52');
  } else {
    await add.click();
    const initial=[Number(await left.inputValue()),Number(await top.inputValue())];
    // A page redraw can replace the handle between locating it and dragging.
    // Repeat the whole step for that case alone. Any other error ends the test.
    for (const end=Date.now()+15000; Date.now()<end;) {
      let box;
      try {
        const handle = page.locator('.move-handle').first();
        await handle.scrollIntoViewIfNeeded({ timeout: 5000 });
        box = await handle.boundingBox({ timeout: 5000 });
      } catch (error) {
        if (!/not attached to the DOM/i.test(String(error?.message))) throw error;
      }
      if (!box) { await page.waitForTimeout(100); continue; }
      await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.5);
      await page.mouse.down();
      try { await page.mouse.move(box.x + box.width * 0.25 + 60, box.y + box.height * 0.5 + 40, { steps: 8 }); }
      finally { await page.mouse.up(); }
      moved=[Number(await left.inputValue()),Number(await top.inputValue())];
      if (moved[0]>initial[0]&&moved[1]>initial[1]) break;
    }
    assert.ok(moved&&moved[0]>initial[0]&&moved[1]>initial[1]);
  }
  const beforeSave=await client.getRequest(record.id);
  assert.equal(beforeSave.status,'draft');
  assert.equal(beforeSave.placement.fields.length,0);
  await page.reload();
  await page.getByText('Your draft boxes were restored from this tab.').waitFor();
  await page.getByLabel('Choose a box to edit').selectOption('0');
  await left.waitFor({state:'visible'});
  assert.deepEqual([Number(await left.inputValue()),Number(await top.inputValue())],keyboard?[42,52]:moved);
  await page.getByRole('button', { name: 'Save boxes' }).click();
  await page.getByRole('heading', { name: 'Boxes saved' }).waitFor();
  const saved = await until(async () => {
    const value = await client.getRequest(record.id);
    return value.placement.mode === 'fields' && value.placement.fields.length ? value : undefined;
  });
  assert.equal(saved.status,'draft');
  assert.equal(saved.placement.fields[0].type, 'signature');
  if (keyboard) { assert.equal(saved.placement.fields[0].x, 42); assert.equal(saved.placement.fields[0].y, 52); }
  else assert.deepEqual([saved.placement.fields[0].x,saved.placement.fields[0].y],moved);
  await client.sendRequest(record.id);
  await invitation(record.id);
}


async function placedMultiPage() {
  const source = await PDFDocument.create();
  for (let i = 1; i <= 3; i++) {
    source.addPage([612, 792]).drawText('Original page ' + i, { x: 45, y: 740, size:24 });
  }
  const originalBytes = await source.save();
  const uploaded = await client.uploadPdf(originalBytes, 'three-pages.pdf');
  const record = await request('placed-multipage', { mode: 'fields', fields: [] }, false, uploaded.id);
  const original = await measurePdf(await client.download(record.id, 'presented'));
  const signatureBox = { type: 'signature', page: 2, x: 80, y: 180, width: 180, height: 80 };
  const dateBox = { type: 'date', page: 2, x: 320, y: 190, width: 130, height: 32 };
  const placement = await open((await client.createPlacementSession(record.id)).url);
  await placement.getByRole('img', { name: 'Document page 1', exact: true }).waitFor();
  await placement.getByRole('button', { name: 'Next page', exact: true }).first().click();
  await placement.getByRole('img', { name: 'Document page 2', exact: true }).waitFor();

  for (const box of [signatureBox, dateBox]) {
    await placement.getByLabel('Box type').selectOption(box.type);
    await placement.getByRole('button', { name: 'Add box to this page' }).click();
    if (box.type === 'date') {
      for (const [label, value] of [['Left (points)', signatureBox.x], ['Top (points)', signatureBox.y]]) {
        const input = placement.getByLabel(label);
        await input.fill(String(value));
        await input.press('Tab');
      }
      await placement.getByText(/Box 2.*overlaps Box 1/i).waitFor();
      assert.equal(await placement.getByRole('button', { name: 'Save boxes' }).isDisabled(), true);
      const height = placement.getByLabel('Height (points)');
      await height.fill('1000');
      await height.press('Tab');
      assert.equal(await height.inputValue(), '40');
    }
    for (const [label, value] of [
      ['Left (points)', box.x], ['Top (points)', box.y],
      ['Width (points)', box.width], ['Height (points)', box.height],
    ]) {
      const input = placement.getByLabel(label);
      await input.fill(String(value));
      await input.press('Tab');
      assert.equal(Number(await input.inputValue()), value);
    }
  }
  await placement.getByRole('button', { name: 'Save boxes' }).click();
  await placement.getByRole('heading', { name: 'Boxes saved' }).waitFor();
  const saved = await client.getRequest(record.id);
  assert.equal(saved.placement.mode, 'fields');
  assert.deepEqual(saved.placement.fields.map(({ id, signerId, ...box }) => box), [signatureBox, dateBox]);

  await client.sendRequest(record.id);
  const link = await invitation(record.id);
  const documentPath = '/link' + new URL(link).pathname + '/document';
  let reads=0, refusedAt=0;
  const signing = await open(link,1280,[{path:documentPath,method:'GET',statusText:'503 (Service Unavailable)',status:503,code:'unavailable'}],async page => {
    await page.route('**' + documentPath,async route => {
      reads++;
      if(reads===1) {
        refusedAt=Date.now();
        await route.fulfill({status:503,headers:{'Retry-After':'2'},json:{error:{code:'unavailable',message:'Service busy'}}});
      } else {
        assert.ok(Date.now()-refusedAt>=1900,'Document retried before Retry-After');
        await route.continue();
      }
    });
  });
  await signing.getByText(/service is busy.*trying again/i).waitFor();
  await signing.getByRole('img', { name: 'Document page 1', exact: true }).waitFor();
  assert.equal(reads,2);
  await signing.getByRole('textbox', { name: 'Your name', exact: true }).fill('Signer');
  await signing.getByRole('checkbox').last().check();
  await readCurrent(signing,2);
  const submit = signing.getByRole('button', { name: 'Sign document' });
  const requirements = signing.locator('#sign-requirements');
  assert.equal(await requirements.textContent(), 'Read 2 more pages.');
  assert.equal(await submit.isDisabled(), true);
  await signing.getByRole('button', { name: 'Next page', exact: true }).first().click();
  await signing.getByRole('img', { name: 'Document page 2', exact: true }).waitFor();
  await readCurrent(signing,1);
  assert.equal(await requirements.textContent(), 'Read 1 more page.');
  assert.equal(await submit.isDisabled(), true);
  await signing.getByRole('button', { name: 'Next page', exact: true }).first().click();
  await signing.getByRole('img', { name: 'Document page 3', exact: true }).waitFor();
  await readCurrent(signing,0);
  assert.equal(await requirements.textContent(), 'Ready to sign.');
  assert.equal(await submit.isEnabled(), true);
  await signing.getByLabel('Signature method').selectOption('drawn');
  assert.equal(await submit.isDisabled(), true);
  assert.equal(await requirements.textContent(), 'Add your signature.');
  const canvas = signing.locator('#drawing');
  assert.deepEqual(await canvas.evaluate(node => [node.width, node.height]), [600, 180]);
  await draw(signing, canvas);
  assert.equal(await requirements.textContent(), 'Ready to sign.');
  await submit.click();

  const completed = await status(record.id, 'completed');
  const bytes = await client.download(record.id, 'sealed');
  assert.equal(sha256(bytes), completed.hashes.sealed);
  const sealed = await measurePdf(bytes);
  assert.equal(sealed.length, 3);
  sealed.forEach((page, index) => assertPageGeometry(original[index], page));
  assertUnchangedPage(original[0], sealed[0]);
  assertUnchangedPage(original[2], sealed[2]);
  const page = sealed[1];
  const date = completed.signers[0].signedAt.slice(0, 10)+' UTC';
  assert.deepEqual(page.texts.map(mark => mark.text), ['Original page 2', date]);
  assert.deepEqual(page.texts[0], original[1].texts[0]);
  assert.equal(page.images.length, 1);
  assertImagePosition(page.images[0], signatureBox, [80, 193, 260, 247]);
  assertTextPosition(page.texts[1], dateBox, [320, 214]);
  console.log('Placed browser measurements', JSON.stringify({
    page: 2, image: page.images[0].bounds, date: { baseline: page.texts[1].baseline, bounds: page.texts[1].bounds },
  }));
}

async function otherSignerFields() {
  const record = await client.createRequest({
    documentId: document.id, title: 'Other signers', senderName: 'Sender',
    signers: [
      {key:'one',name:'Signer',email:'first-box@example.com',order:1},
      {key:'two',name:'م',email:'second-box@example.com',order:2},
    ],
    placement: {mode:'fields',fields:[
      {signer:'one',type:'signature',page:1,x:30,y:100,width:100,height:40},
      {signer:'two',type:'signature',page:1,x:180,y:100,width:100,height:40},
      {signer:'two',type:'name',page:1,x:180,y:160,width:140,height:32},
    ]},
    senderConfirmation: {version:'2026-12-31.v1',accepted:true,confirmedBy:'Sender'},
  });
  const firstLink = await invitation(record.id);
  const one = await open(firstLink);
  await one.getByRole('img', {name:'Document page 1'}).waitFor();
  assert.equal(await one.locator('.other-box').count(), 2);
  assert.deepEqual(await one.locator('.other-box .box-label').allTextContents(),['2','3']);
  await one.getByRole('listitem').filter({hasText:'Box 2, page 1: signature of م'}).waitFor();
  await one.getByRole('listitem').filter({hasText:'page 1: name of م: [U+645]'}).waitFor();
  await one.getByRole('textbox', {name:'Your name',exact:true}).fill('Signer');
  await one.getByRole('checkbox').last().check();
  await readCurrent(one,0);
  await one.getByRole('button',{name:'Sign document'}).click();
  const secondLink=await invitation(record.id,firstLink);
  const two=await open(secondLink);
  await two.getByRole('img', {name:'Document page 1'}).waitFor();
  assert.equal(await two.locator('.other-box').count(), 1);
  await two.getByRole('listitem').filter({hasText:'page 1: signature of Signer'}).waitFor();
  assert.deepEqual(await two.locator('.box:not(.other-box) .box-label').allTextContents(),['1','2']);
  await two.getByRole('listitem').filter({hasText:'Box 2, page 1: name (yours): [U+645]'}).waitFor();
  const name=two.getByRole('textbox',{name:'Your name',exact:true});
  await name.fill('م');
  await two.getByRole('checkbox').last().check();
  await readCurrent(two,0);
  const refusal=two.waitForResponse(response=>new URL(response.url()).pathname==='/link'+new URL(secondLink).pathname&&response.request().method()==='POST');
  expectedResponses.push({path:'/link'+new URL(secondLink).pathname,statusText:'400 (Bad Request)'});
  await two.getByRole('button',{name:'Sign document'}).click();
  const response=await refusal;assert.equal(response.status(),400);assert.equal((await response.json()).error.code,'invalid_request');
  await two.getByText(/Your typed name cannot be printed using the available letters/).waitFor();
  const method = two.getByLabel('Signature method');
  assert.equal(await method.inputValue(),'drawn');
  assert.equal(await two.getByRole('checkbox').last().isChecked(),false);
  await method.selectOption('typed');
  assert.equal(await name.inputValue(),'م');
  await method.selectOption('drawn');
  await draw(two,two.locator('#drawing'));
  await two.getByRole('checkbox').last().check();
  await two.getByRole('button',{name:'Sign document'}).click();
  await status(record.id,'completed');
}

try {
  const resent = await request('resent');
  const previous = await invitation(resent.id);
  const cooldownStart=Date.now();
  const cooldown=await fetch(baseUrl+'/v1/signature-requests/'+resent.id+'/resend',{method:'POST',headers:{authorization:'Bearer '+apiKey}});
  assert.equal(cooldown.status,429);
  assert.equal((await cooldown.json()).error.code,'email_limit');
  const seconds=Number(cooldown.headers.get('retry-after'));assert.ok(seconds>=1);
  await placedMultiPage();
  await otherSignerFields();
  await place('mouse', false);
  await place('keyboard', true);
  for (const width of [320, 1280]) {
    await sign(`typed-${width}`, 'typed', width);
    await sign(`drawn-${width}`, 'drawn', width);
  }

  await delay(Math.max(0,seconds*1000-(Date.now()-cooldownStart)));
  await client.resendRequest(resent.id);
  const current = await invitation(resent.id, previous);
  const oldPath = '/link' + new URL(previous).pathname + '/outcome';
  const oldPage = await open(previous, 1280, [{ path: oldPath, method: 'GET', statusText: '404 (Not Found)' }]);
  await oldPage.getByText(/(?:link.*(?:invalid|expired|not valid)|(?:invalid|expired).*link)/i).first().waitFor();
  const newPage = await open(current);
  await newPage.getByRole('checkbox').last().waitFor();
  assert.deepEqual(problems, []);
  console.log('Browser multi-page placement, reading, signing and resend checks passed.');
} catch (error) {
  await mkdir(screenshots, { recursive: true });
  await Promise.allSettled(pages.map((page, index) => page.screenshot({ path: `${screenshots}/page-${index + 1}.png`, fullPage: true })));
  throw error;
} finally {
  await browser.close();
}
