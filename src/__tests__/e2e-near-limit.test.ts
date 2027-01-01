import { expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration, until } from './integration-fixture.js';
import { LIMITS, SENDER_CONFIRMATION } from '../contract/index.js';
import { signFromLink, sha256 } from '../../examples/outside-client/client.mjs';

// Measure the real engine invocation, without timing the HTTP upload or database.
vi.mock('../pdf/index.js', async importOriginal => {
  const actual=await importOriginal<typeof import('../pdf/index.js')>();
  return {...actual,createPdfEngine:()=>{
    const engine=actual.createPdfEngine();
    if (!process.env.NEAR_LIMIT_TIMING) return engine;
    return {...engine,async inspect(bytes:Uint8Array){
      const start=performance.now();
      try { return await engine.inspect(bytes); }
      finally {
        const elapsed=Math.round(performance.now()-start);
        const path=process.env.NEAR_LIMIT_TIMING === '1' ? join(tmpdir(),'osedocsign-near-limit-timing.log') : process.env.NEAR_LIMIT_TIMING!;
        appendFileSync(path,`Near-limit inspection ms: ${elapsed}\n`);
      }
    }};
  }};
});

// Three pages share one large stream with an unclosed graphics state in the
// upload. The engine preserves balanced streams in place but isolates an
// unclosed state in a separate compressed form for each page.
async function nearLimitPdf(noiseMiB: number) {
  const pdf=await PDFDocument.create();
  const noise='q\n%'+randomBytes(noiseMiB*1024*1024).toString('base64')+'\n';
  const contents=Buffer.concat([Buffer.from(noise),Buffer.alloc(LIMITS.documentBytes-noise.length-4096,32)]);
  const stream=pdf.context.register(pdf.context.stream(contents));
  for(let i=0;i<3;i++) pdf.addPage().node.set(PDFName.of('Contents'),stream);
  return pdf.save({useObjectStreams:false});
}

it.skipIf(!databaseUrl)('accepts a valid upload just under 20 MiB and reads and seals its larger presented copy', async () => {
  const f = await integration();
  try {
    const service = await f.start();
    const { client } = await f.account(service);
    const bytes=await nearLimitPdf(8);
    expect(bytes.length).toBeGreaterThan(LIMITS.documentBytes-4096);
    expect(bytes.length).toBeLessThan(LIMITS.documentBytes);
    const doc = await client.uploadPdf(bytes,'near-limit.pdf');
    const record = await client.createRequest({
      documentId:doc.id,title:'Near limit',senderName:'Sender',
      signers:[{key:'one',name:'Signer',email:'large@example.com',order:1}],
      senderConfirmation:{version:SENDER_CONFIRMATION.version,accepted:true,confirmedBy:'Sender'},
    });
    const presented = await client.download(record.id,'presented');
    expect(presented.length).toBeGreaterThan(LIMITS.documentBytes);
    expect(presented.length).toBeLessThanOrEqual(LIMITS.presentedBytes);
    expect(sha256(presented)).toBe(doc.presentedSha256);
    await signFromLink(await until(() => f.mailbox('large@example.com')));
    let completed=await client.getRequest(record.id);
    for(let attempt=0;completed.status!=='completed'&&attempt<60;attempt++){
      await delay(500);
      completed=await client.getRequest(record.id);
    }
    expect(completed.status).toBe('completed');
    expect(sha256(await client.download(record.id,'sealed'))).toBe(completed.hashes.sealed);
  } finally { await f.close(); }
}, 55_000);

it.skipIf(!databaseUrl)('refuses a clean copy larger than the 25 MiB presented limit with the size error', async () => {
  const f = await integration();
  try {
    const service = await f.start();
    const { client } = await f.account(service);
    const bytes=await nearLimitPdf(9);
    expect(bytes.length).toBeLessThan(LIMITS.documentBytes);
    await expect(client.uploadPdf(bytes,'too-large-presented.pdf')).rejects.toMatchObject({status:413,code:'document_too_large'});
  } finally {await f.close();}
}, 45_000);
