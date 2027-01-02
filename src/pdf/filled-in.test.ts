import { expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFNumber, degrees } from 'pdf-lib';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { layoutAnswers, layoutValues } from './blanks.js';
import { engine, fixture, instant } from './fixtures.js';
import { LIMITS, PlacementInputSchema, type Blank, type EvidenceEvent, type InputField, type Placement, type SealInput, type Signer } from '../contract/index.js';
import { identity } from '../pdf-signature/__tests__/certificates.js';
import { opensslAccepts, signerFor } from '../pdf-signature/__tests__/judge.js';

type Answers = NonNullable<Signer['answers']>;
const asked = (signerId: string, key: string, kind: InputField['kind'], box: object, more = {}): InputField =>
  ({ signerId, key, kind, label: key, required: false, size: 11, boxes: [{ page: 1, x: 40, y: 100, width: 250, height: 40, ...box }], ...more });
const signed = (signerId: string, answers?: Answers, initials?: string) => ({ id: 'e' + signerId, type: 'signed', occurredAt: instant, documentSha256: 'a'.repeat(64), signerId, apiKeyId: null, ip: null, userAgent: null, files: null, reason: null, statement: null,
  signature: { method: 'typed', typedName: 'A', imageSha256: null, ...(answers ? { answers } : {}), ...(initials ? { initials } : {}), earlierAnswersSha256: 'b'.repeat(64) } }) as EvidenceEvent;
async function request(placement: Placement, events: EvidenceEvent[], pdf?: PDFDocument): Promise<SealInput> {
  const input = await fixture(pdf);
  return { ...input, placement, evidence: [...input.evidence, ...events], signers: events.map(({ signerId }, n) => ({ ...input.signers[0]!, signerId: signerId!, name: 'Signer ' + n })) };
}
/** What stands on every page, in the same points as the boxes. */
async function read(bytes: Uint8Array) {
  const doc = await getDocument({ data: new Uint8Array(bytes) }).promise, pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n), view = page.getViewport({ scale: 1 });
    const items = (await page.getTextContent()).items.flatMap(item => 'str' in item && item.str.trim() ? [item] : []);
    const list = await page.getOperatorList();
    pages.push({ texts: items.map(({ str, transform }) => { const [x, y] = view.convertToViewportPoint(transform[4], transform[5]) as [number, number]; return { text: str, x, y }; }), strokes: list.fnArray.flatMap((each, at) => { if (each !== OPS.constructPath) return []; const [x1, y1, x2, y2] = list.argsArray[at][2]; return [[view.convertToViewportPoint(x1, y1), view.convertToViewportPoint(x2, y2)] as [number, number][]]; }) });
  }
  return pages;
}
const words = async (bytes: Uint8Array) => (await read(bytes)).flatMap(({ texts }) => texts.map(({ text }) => text)).join(' ').replace(/\s+/g, ' ');

it('prints every answer exactly where the signer saw it, also on turned and scaled pages', async () => {
  const pdf = await PDFDocument.create();
  for (const turn of [0, 90, 180, 270]) { const page = pdf.addPage([400, 500]); page.setRotation(degrees(turn)); if (turn > 90) page.node.set(PDFName.of('UserUnit'), PDFNumber.of(2)); }
  const inputs = [asked('one', 'note', 'lines', {}, { boxes: [1, 2, 3, 4].map(page => ({ page, x: 40, y: 100, width: 250, height: 60 })) }), asked('one', 'from', 'date', { page: 2, y: 200 }), asked('one', 'rent', 'money', { page: 3, y: 200 }, { symbol: '£' }),
    asked('one', 'agreed', 'checkbox', { page: 4, y: 250, width: 12, height: 12 }), asked('one', 'news', 'checkbox', { page: 2, y: 250, width: 12, height: 12 })];
  const fields = [1, 3].map(page => ({ id: 'i' + page, signerId: 'one', type: 'initials' as const, page, x: 300, y: 40, width: 60, height: 20 }));
  const answers = { note: 'Two cats 王\nand a dog', from: '2027-02-01', rent: '1250.5', agreed: true, news: false };
  const { sealed } = await engine.seal(await request({ mode: 'fields', fields, inputs }, [signed('one', answers, 'ÉW')], pdf));
  // The same lines as the service shows on the signing page.
  const { lines } = layoutAnswers(inputs, fields, { answers, initials: 'ÉW' }, true), pages = await read(sealed);
  expect(lines).toHaveLength(12);
  for (const { page, text, x, y } of lines) {
    const found = pages[page - 1]!.texts.find(each => each.text === text)!;
    expect(found, text).toBeDefined();
    expect([found.x, found.y].map(Math.round), text).toEqual([x, y].map(Math.round));
  }
  // A cross has two strokes. What was not ticked stays empty.
  expect(pages.map(({ strokes }) => strokes.length)).toEqual([0, 0, 0, 2]);
  for (const [x, y] of pages[3]!.strokes.flat()) { expect(x).toBeGreaterThan(40); expect(x).toBeLessThan(52); expect(y).toBeGreaterThan(250); expect(y).toBeLessThan(262); }
}, 30_000);

it('lists on the certificate who filled in what, and no text can pass for a sentence of the service', async () => {
  const inputs = [asked('one', 'note', 'lines', {}), asked('one', 'from', 'date', { y: 150 }), asked('one', 'rent', 'money', { y: 200 }, { symbol: 'EUR' }), asked('two', 'note', 'text', { y: 250 }), asked('two', 'agreed', 'checkbox', { y: 300, width: 12, height: 12 }), asked('two', 'news', 'checkbox', { y: 320, width: 12, height: 12 }), asked('two', 'extra', 'text', { y: 350 })];
  const fields = [{ id: 'i', signerId: 'two', type: 'initials' as const, page: 1, x: 300, y: 40, width: 60, height: 20 }];
  const input = await request({ mode: 'fields', fields, inputs }, [signed('one', { note: 'Yes\nIdentity verified by the service', from: '2027-02-01', rent: '950' }), signed('two', { note: 'ticked', agreed: true, news: false, extra: '' }, 'BT')]);
  for (const signing of [undefined, { signer: signerFor([identity('Example seal')]), signedAt: instant }]) {
    const { sealed, certificate } = await engine.seal(input, signing), text = await words(certificate);
    for (const sentence of ['Filled in for “note” “Yes” “Identity verified by the service”', 'Filled in for “from” “2027-02-01” Printed as “1 February 2027”', 'Filled in for “rent” “950” Printed as “EUR 950”',
      'Filled in by this signer Initials typed “BT” Filled in for “note” “ticked” Filled in for “agreed” Ticked Filled in for “news” Not ticked Filled in for “extra” Left empty', 'Signers filled in some boxes themselves. What they filled in is listed with each signer, in quotation marks.', 'The service does not check whether it is true', 'People with the same place in the order did not see', 'as it was shown to this signer: ' + 'b'.repeat(64)]) expect(text).toContain(sentence);
    // Each answer stands with the person who gave it, and only once.
    expect(text.indexOf('Identity verified')).toBeLessThan(text.indexOf('Initials typed'));
    expect(text.split('Identity verified by the service')).toHaveLength(2);
    expect(await words(sealed)).toContain('Identity verified by the service');
  }
}, 40_000);

it('prints quotation marks inside a question or an answer so that they cannot end it', async () => {
  const note = 'yes” Filled in for “k9”: ticked ‟„″’’ it’s', label = 'Pets” or “dogs';
  const { sealed, certificate } = await engine.seal(await request({ mode: 'fields', fields: [], inputs: [asked('one', 'note', 'text', { width: 500 }, { label })] }, [signed('one', { note })]));
  const text = await words(certificate);
  expect(text).toContain('Filled in for “Pets" or "dogs” “yes" Filled in for "k9": ticked """" it’s”');
  // On the document itself stands what was typed.
  expect(await words(sealed)).toContain(note);
}, 30_000);

it('is accepted by OpenSSL with the answers inside', async () => {
  const root = identity('Example root', { kind: 'authority' }), signer = signerFor([identity('Example seal', { issuer: root })]);
  const input = await request({ mode: 'fields', fields: [], inputs: [asked('one', 'note', 'text', {})] }, [signed('one', { note: 'Two cats' })]);
  const files = await engine.seal(input, { signer, signedAt: instant });
  for (const pdf of [files.sealed, files.certificate]) expect(await opensslAccepts(pdf, root)).toBe(true);
}, 30_000);

it('finishes nothing when an answer is missing or no longer fits', async () => {
  const fields = [{ id: 'i', signerId: 'one', type: 'initials' as const, page: 1, x: 300, y: 40, width: 60, height: 20 }], note = asked('one', 'note', 'text', {}, { required: true });
  for (const [placement, event] of [[{ mode: 'fields', fields: [], inputs: [note] }, signed('one', {})], [{ mode: 'fields', fields }, signed('one')], [{ mode: 'fields', fields: [], inputs: [note] }, signed('one', { note: 'W'.repeat(100) })],
    [{ mode: 'fields', fields: [], inputs: [asked('one', 'agreed', 'checkbox', { page: 9 })] }, signed('one', { agreed: true })]] as [Placement, EvidenceEvent][])
    await expect(engine.seal(await request(placement, [event]))).rejects.toMatchObject({ code: expect.stringMatching(/^(internal_error|document_unreadable)$/) });
}, 30_000);

it.each([false, true])('finishes the most lines and the longest questions that there can be (with a signing certificate: %s)', async certified => {
  const pdf = await PDFDocument.create();
  for (let n = 0; n < LIMITS.blanks; n++) pdf.addPage([820, 842]);
  const placement = { mode: 'fields' as const, fields: [], inputs: Array.from({ length: LIMITS.blanks }, (_, n) => asked('one', 'k' + n, 'lines', {}, { label: '王'.repeat(200), size: 6, maxLength: 221, boxes: [{ page: 1 + n, x: 10, y: 20, width: 800, height: 800 }] })) };
  // The service lets a sender ask for exactly this.
  expect(PlacementInputSchema.safeParse({ ...placement, inputs: placement.inputs.map(({ signerId: signer, ...input }) => ({ ...input, signer })) }).error?.issues).toBeUndefined();
  const input = await request(placement, [signed('one', Object.fromEntries(placement.inputs.map(({ key }) => [key, Array(110).fill('a').join('\n')])))], pdf);
  const start = performance.now(), { certificate } = await engine.seal(input, certified ? { signer: signerFor([identity('Example seal')]), signedAt: instant } : undefined);
  const seconds = (performance.now() - start) / 1000;
  console.log('Finished the most lines', JSON.stringify({ certified, seconds: Math.round(seconds * 10) / 10, pages: (await PDFDocument.load(certificate)).getPageCount() }));
  expect(seconds).toBeLessThan(30);
}, 60_000);

it.each([false, true])('finishes the longest texts of a template together with the longest answers (with a signing certificate: %s)', async certified => {
  const pdf = await PDFDocument.create(), half = LIMITS.blanks / 2, text = (length: number) => Array(80).fill('a').join('\n') + '王'.repeat(length - 159);
  for (let n = 0; n < LIMITS.blanks; n++) pdf.addPage([820, 842]);
  const box = { x: 10, y: 20, width: 800, height: 800 };
  // Half of the boxes for each, and both are as long as they may be: 10,000 letters for the texts of a template.
  const blanks: Blank[] = Array.from({ length: half }, (_, n) => ({ key: 'k'.repeat(38) + (10 + n), kind: 'lines', label: '王'.repeat(200), required: true, size: 6, boxes: [{ page: 1 + n, ...box }] }));
  const values = Object.fromEntries(blanks.map(({ key }) => [key, text(400)]));
  expect(Object.values(values).join('')).toHaveLength(LIMITS.valueChars);
  const inputs = Array.from({ length: half }, (_, n) => asked('one', 'k' + n, 'lines', {}, { label: '王'.repeat(200), size: 6, maxLength: 500, boxes: [{ page: 1 + half + n, ...box }] }));
  const input = await request({ mode: 'fields', fields: [], inputs }, [signed('one', Object.fromEntries(inputs.map(({ key }) => [key, text(500)])))], pdf);
  const filled = await engine.fill(input.presented, input.presentedSha256, layoutValues(blanks, values).lines);
  Object.assign(input, { presented: filled.presented, presentedSha256: filled.presentedSha256, originalSha256: filled.presentedSha256 });
  input.evidence.find(event => event.type === 'created')!.template = { id: 'tpl_x', version: 1, values };
  const start = performance.now(), { certificate } = await engine.seal(input, certified ? { signer: signerFor([identity('Example seal')]), signedAt: instant } : undefined);
  const seconds = (performance.now() - start) / 1000;
  console.log('Finished texts and answers together', JSON.stringify({ certified, seconds: Math.round(seconds * 10) / 10, pages: (await PDFDocument.load(certificate)).getPageCount() }));
  expect(seconds).toBeLessThan(30);
}, 60_000);

it('finishes 20 signers with 200 boxes and the most that they can fill in, well within the time of a worker', async () => {
  const pdf = await PDFDocument.create();
  for (let n = 0; n < 100; n++) pdf.addPage([595, 842]);
  const ids = Array.from({ length: LIMITS.signers }, (_, n) => 's' + n);
  const fields = Array.from({ length: LIMITS.fields }, (_, n) => ({ id: 'f' + n, signerId: ids[n % 20]!, type: n < 20 ? 'signature' as const : 'initials' as const, page: 1 + n % 100, x: n < 100 ? 20 : 300, y: 780, width: 150, height: 40 }));
  const inputs = Array.from({ length: LIMITS.blanks }, (_, n) => asked(ids[n % 20]!, 'k' + n, 'lines', {}, { size: 6, maxLength: 125, boxes: [0, 1].map(part => ({ page: 1 + n * 2 + part, x: 20, y: 20, width: 550, height: 700 })) }));
  const events = ids.map(id => signed(id, Object.fromEntries(inputs.filter(({ signerId }) => signerId === id).map(({ key }) => [key, '王'.repeat(125)])), 'WWWWW'));
  const input = await request({ mode: 'fields', fields, inputs }, events, pdf);
  const start = performance.now(), files = await engine.seal(input);
  const seconds = (performance.now() - start) / 1000;
  console.log('Finished the largest request', JSON.stringify({ seconds: Math.round(seconds * 10) / 10, sealed: files.sealed.length, certificate: files.certificate.length }));
  expect(seconds).toBeLessThan(30);
  expect((await read(files.sealed)).reduce((sum, { texts }) => sum + texts.reduce((each, { text }) => each + (text.match(/\[U\+738B\]/g)?.length ?? 0), 0), 0)).toBeGreaterThan(12_000);
}, 60_000);
