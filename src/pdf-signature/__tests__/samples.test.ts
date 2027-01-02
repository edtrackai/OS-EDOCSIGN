import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFNumber, degrees } from 'pdf-lib';
import { engine, fixture } from '../../pdf/fixtures.js';
import { identity } from './certificates.js';
import { signerFor } from './judge.js';
import { kinds } from './kinds.js';
import { opensslTimestamp, serveOnce } from './servers.js';

const folder = process.env.SIGNED_SAMPLES;

// Programs that know the whole PDF standard look at these files afterwards: .github/ci/check-signed-pdfs.py
it.skipIf(!folder)('writes signed PDFs for other programs to check', async () => {
  await mkdir(folder!, { recursive: true });
  const root = identity('Example root', { algorithm: 'RS256', kind: 'authority' }), between = identity('Example issuer', { kind: 'authority', issuer: root });
  const clock = identity('Example clock', { algorithm: 'RS256', issuer: root, kind: 'timestamps' });
  const server = await serveOnce(async (_, body, response) => response.end(await opensslTimestamp(body, clock)));
  await writeFile(join(folder!, 'root.pem'), root.certificate.toString());
  const pages = await PDFDocument.create();
  for (let index = 0; index < 200; index++) {
    const page = pages.addPage([300 + index, 400]);
    page.drawText(`Page ${index + 1}`);
    page.setRotation(degrees(90 * (index % 4)));
    if (index % 3 === 0) page.node.set(PDFName.of('UserUnit'), PDFNumber.of(2));
  }
  let written = 0;
  try {
    for (const algorithm of ['RS256', 'ES256', 'ES384'] as const) for (const timestampUrl of [undefined, server.url]) {
      const signer = signerFor([identity(`Example seal ${algorithm}`, { algorithm, issuer: between }), between], { timestampUrl });
      const files = await engine.seal(await fixture(algorithm === 'ES256' ? pages : undefined), { signer, signedAt: new Date().toISOString() });
      for (const file of ['sealed', 'certificate'] as const) {
        await writeFile(join(folder!, `${algorithm}-${timestampUrl ? 'time' : 'plain'}-${file}.pdf`), files[file]);
        written++;
      }
    }
  } finally { await server.close(); }
  expect(written).toBe(12);
  const input = await fixture(), list = [];
  await mkdir(join(folder!, 'kinds'), { recursive: true });
  for (const [index, { extensions, ...kind }] of kinds.entries()) {
    const { sealed } = await engine.seal(input, { signer: signerFor([identity('Example', { issuer: root, extensions })]), signedAt: new Date().toISOString() });
    await writeFile(join(folder!, 'kinds', `${index}.pdf`), sealed);
    list.push({ file: `${index}.pdf`, ...kind });
  }
  await writeFile(join(folder!, 'kinds', 'kinds.json'), JSON.stringify(list));
}, 120_000);
