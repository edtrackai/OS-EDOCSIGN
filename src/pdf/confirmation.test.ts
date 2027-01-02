import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { makePng } from './png-fixtures.js';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { engine, fixture } from './fixtures.js';

it('requires a recorded statement and matching person', async () => {
  const input = await fixture();
  const event = input.evidence[0]!;
  input.evidence = [];
  await expect(engine.seal(input)).rejects.toMatchObject({code:'internal_error'});
  input.evidence = [event]; input.confirmedBy = 'Different person';
  await expect(engine.seal(input)).rejects.toMatchObject({code:'internal_error'});
}, 15000);
it('prints the recorded confirmation and readable evidence', async () => {
  const input = await fixture();
  const event = input.evidence[0]!;
  event.statement = { version:'previous-version', text:'Recorded wording only.', agreedBy:input.confirmedBy };
  event.userAgent='Example browser'; event.ip='192.0.2.10'; event.reason='Example reason';
  input.evidence.push({...event,id:'signed',type:'signed',signerId:'one',signature:{method:'typed',typedName:'Épreuve',imageSha256:null,nameDifferenceStatement:'I confirm the different invited name.'},statement:{version:'consent-version',text:'Recorded consent.',agreedBy:'Épreuve'}});
  const delivery={...event,signerId:'one',statement:null,occurredAt:'2026-01-01T11:00:00.000Z'};
  input.evidence.push({...delivery,id:'opened',type:'link_opened'},{...delivery,id:'delivered',type:'document_delivered'},{...delivery,id:'placement',type:'placement_changed'});
  const result=await engine.seal(input);
  const loading=getDocument({data:result.certificate});
  const doc=await loading.promise;
  try {
    const lines=[];
    for(let i=1;i<=doc.numPages;i++) lines.push(...(await (await doc.getPage(i)).getTextContent()).items.map(item=>'str' in item ? item.str : ''));
    const text=lines.join(' ').replace(/\s+/g,' ');
    for(const expected of ['previous-version','Recorded wording only.','Confirming person','Example browser','192.0.2.10','Example reason','Method: typed','Recorded consent.','12:00:00 UTC','The service released the complete document for download by this signer: 1 January 2026, 11:00:00 UTC.','SHA-256 of the released document: '+input.presentedSha256, 'This does not show that the signer received or read it.', 'signing link used', 'document released for download', 'placement changed', 'Typed text: “Épreuve”', 'Example account', 'Last signature recorded by the service 1 January 2026, 12:00:00 UTC', 'Ed25519', 'holder of this service’s proof key', 'original document, presented PDF, sealed PDF and certificate', 'completion time recorded by the service', 'It does not show when or whether the files were sent to anyone.', 'IP address recorded', 'Name recorded with acceptance', 'I confirm the different invited name.', 'has not verified the identities']) expect(text).toContain(expected);
    expect(text).not.toContain('I confirm that this document');
    expect(text).not.toContain('All signers were shown');
    expect(text).not.toContain('left the service');
    expect(text).not.toContain('document sent');
  } finally { await loading.destroy(); }
}, 15000);

it('collapses padded certificate text and indents all continuation lines', async () => {
  const input = await fixture();
  input.title = 'Example' + ' '.repeat(400) + 'agreement';
  input.signers[0]!.name = 'Signer\t\n' + ' '.repeat(300) + 'Name';
  input.evidence[0]!.userAgent = 'Browser' + ' '.repeat(600) + 'release ' + 'long identifier '.repeat(12) + 'CONTINUATIONMARK';
  const result = await engine.seal(input);
  const loading = getDocument({data:result.certificate});
  const doc = await loading.promise;
  try {
    const lines = [];
    for (let i=1; i<=doc.numPages; i++) {
      const items = (await (await doc.getPage(i)).getTextContent()).items;
      lines.push(...items.filter(item => 'str' in item));
    }
    expect(lines.some(item => item.str === '“Example agreement”')).toBe(true);
    expect(lines.some(item => item.str.includes('Signer Name'))).toBe(true);
    const browser = lines.find(item => item.str.startsWith('User-agent reported by the client: “Browser release'));
    expect(browser?.transform[4]).toBeCloseTo(56);
    const continuation = lines.find(item => item.str.includes('CONTINUATIONMARK'));
    expect(continuation?.transform[4]).toBeCloseTo(68);
    expect(lines.every(item => !/ {2,}/.test(item.str))).toBe(true);
  } finally { await loading.destroy(); }
}, 15000);

it('records the drawing hash and does not invent a delivery',async()=>{
  const input=await fixture();
  const imagePng=makePng(6,8,true,false).png;
  const imageSha256=createHash('sha256').update(imagePng).digest('hex');
  input.signers[0]!.signature={method:'drawn',imagePng};
  input.evidence.push({...input.evidence[0]!,id:'signed',type:'signed',signerId:'one',signature:{method:'drawn',imageSha256,typedName:null,nameDifferenceStatement:null},statement:null});
  const result=await engine.seal(input);
  const loading=getDocument({data:result.certificate});
  try {
    const doc=await loading.promise;
    const lines=[];
    for(let i=1;i<=doc.numPages;i++) lines.push(...(await (await doc.getPage(i)).getTextContent()).items.map(item=>'str' in item?item.str:''));
    const text=lines.join(' ');
    expect(text).toContain(imageSha256);
    expect(text).toContain('No release of the complete document recorded before this signature.');
    expect(text).not.toMatch(/released the complete document|released document/);
    expect(text).toContain(`${input.allSignedAt} UTC`);
  } finally { await loading.destroy(); }
},15000);
