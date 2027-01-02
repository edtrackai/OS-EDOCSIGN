import { drawnSignatureLimits } from './signature-ink.mjs';
import { boxFits, boxIssue } from './placement-check.mjs';
import { Worker } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import { fontCharacters, printable, typedSignatureSupported, formatDate as printDate, layoutText, textWidth, signaturePageNameBox, signaturePageMarkBox } from './font-text.mjs';
import { assertBlanks, assertValueFormats, filledIn, formatValue, layoutAnswers, layoutValues, proposeInitials, type FilledIn } from './blanks.js';
import { createHash } from 'node:crypto';
import { EsignError, FIELD_BOX_PT, LIMITS, type BlankBox, type FilledPdf, type PdfEngine, type PdfWithPlace, type SigningCertificate, type PageInfo, type RedrawnLogo, type PrintedLine, type PlacementInput, type SealInput, type SealedFiles, type ErrorCode, type ErrorIssue } from '../contract/index.js';

const workerUrl = new URL('./engine.mjs', import.meta.url);
const sourceUrl = new URL('../../src/pdf/engine.mjs', import.meta.url);

// A single process-wide queue bounds the combined memory of PDF jobs.
const pdfQueue = { active: 0, waiting: [] as (() => void)[], concurrency: 2, capacity: Infinity };
const imageQueue = { active: 0, waiting: [] as (() => void)[], concurrency: 1, capacity: 8 };
/** Logos come from other software and can wait. In a queue of their own they never hold up a signature. */
const logoQueue = { active: 0, waiting: [] as (() => void)[], concurrency: 1, capacity: 4 };
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
let activeJobs = 0, contentionEpoch = 0;
const inspectionHeadroom = 512 * 1024 * 1024;
const logoTooLarge = () => new EsignError('invalid_request', {issues:[{path:'logo',message:`Use a PNG picture of at most ${LIMITS.logoBytes / 1000} kB.`}]});
const complexDocument = () => new EsignError('document_unreadable', {issues:[{path:'document',message:'This PDF is too complex to inspect. Print it to a new PDF or split it into smaller documents.'}]});
export const DRAWN_SIGNATURE_LIMITS = { ...drawnSignatureLimits, minimumBoxPt:LIMITS.signatureBoxMinPt } as const;
export function formatDate(instant: string): string {
  return printDate(instant);
}

export function canPrintName(name: string): boolean {
  return formatName(name) === name.normalize('NFC');
}

let nameCharacters: Set<number> | undefined;
let fontChecked = false;
export function formatName(name: string): string {
  return printable(name, nameCharacters ??= new Set(fontCharacters()), true);
}

/** All that the worker learns about the digital signature. It reads files from strangers, so it never gets a key. */
interface SigningPlace { reservedBytes: number; signedAt: string; certificate: SigningCertificate }
type WorkerInput = SealInput & { filledIn?: FilledIn; signing?: SigningPlace; sealedSha256?: string } | { presentedSha256: string; lines: PrintedLine[] } | { presentedSha256: string; pages: PageInfo[]; boxes: BlankBox[] };
function run<T>(operation: 'inspect' | 'seal' | 'certificate' | 'signature_image' | 'logo' | 'fill' | 'words', bytes: Uint8Array, input?: WorkerInput): Promise<T> {
  const image = operation === 'signature_image';
  const queue = image ? imageQueue : operation === 'logo' ? logoQueue : pdfQueue;
  if (queue.waiting.length >= queue.capacity) return Promise.reject(new EsignError('unavailable'));
  const maximum = image ? LIMITS.signatureImageChars : operation === 'inspect' ? LIMITS.documentBytes : LIMITS.presentedBytes;
  if (!(bytes instanceof Uint8Array)) return Promise.reject(new EsignError(image ? 'invalid_request' : 'document_unreadable', image ? {issues:[{path:'signature.imagePng',message:'Submit a PNG image or draw your signature again.'}]} : undefined));
  if (bytes.byteLength > maximum) return Promise.reject(new EsignError(image ? 'invalid_request' : 'document_too_large', image ? {issues:[{path:'signature.imagePng',message:'Draw a smaller signature image and try again.'}]} : undefined));
  if (operation === 'logo' && bytes.byteLength > LIMITS.logoBytes) return Promise.reject(logoTooLarge());
  const resourceError = () => new EsignError('unavailable');
  return new Promise((resolve, reject) => {
    const start = () => {
      queue.active++;
      if (++activeJobs > 1) contentionEpoch++;
      const epoch = contentionEpoch;
      const enoughMemory = process.availableMemory() >= inspectionHeadroom;
      const isolated = () => (operation === 'inspect' || operation === 'words') && enoughMemory && activeJobs === 1 && epoch === contentionEpoch && process.availableMemory() >= inspectionHeadroom;
      const sealing = operation === 'seal' || operation === 'certificate', heavy = sealing || operation === 'fill';
      let worker: Worker;
      try {
        worker = new Worker(existsSync(workerUrl) ? workerUrl : sourceUrl, {
          workerData: { operation, bytes, input, limits: LIMITS, supportedCharacters: sealing ? fontCharacters() : undefined },
          // A combined 20 MB, 200-page, 100,000-object job used under 125 MiB of live heap.
          // Its parent's settings hold keys and passwords.
          env: {},
          resourceLimits: { maxOldGenerationSizeMb: heavy ? 384 : 192, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
        });
      } catch {
        release(queue); reject(resourceError()); return;
      }
      let finished = false;
      // The combined load took under 7 seconds to inspect and 18 seconds to seal.
      const deadline = heavy ? 45000 : operation === 'logo' ? 5000 : 15000;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        if (!isolated() || typeof worker.cpuUsage !== 'function') { finish(resourceError()); return; }
        // CPU time close to the wall-clock limit means the worker had its
        // processor available. A descheduled worker receives a retryable answer.
        const fallback = setTimeout(() => finish(resourceError()), 50);
        void worker.cpuUsage().then(usage => {
          clearTimeout(fallback);
          finish(isolated() && usage.user + usage.system >= deadline * 800 ? complexDocument() : resourceError());
        }, () => { clearTimeout(fallback); finish(resourceError()); });
      }, deadline);
      function finish(error?: EsignError, value?: T) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        void worker.terminate().catch(() => undefined).then(() => {
          release(queue);
          if (error) reject(error);
          else resolve(value as T);
        });
      }
      worker.once('message', (message: { error?: ErrorCode; issues?: ErrorIssue[]; value?: T }) => {
        if (!timedOut) finish(message.error ? new EsignError(message.error, {issues:message.issues}) : undefined, message.value);
      });
      worker.once('error', error => {
        if (!timedOut) finish((error as NodeJS.ErrnoException).code === 'ERR_WORKER_OUT_OF_MEMORY' && isolated() ? complexDocument() : resourceError());
      });
      worker.once('exit', () => { if (!timedOut) finish(resourceError()); });
    };
    if (queue.active < queue.concurrency) start();
    else queue.waiting.push(start);
  });
}

function release(queue: typeof pdfQueue): void {
  queue.active--;
  activeJobs--;
  queue.waiting.shift()?.();
}

function assertPlacement(pages: PageInfo[], placement: PlacementInput, signers: readonly {key:string;name:string}[]): void {
  const names = new Map(signers.map(signer => [signer.key,signer.name]));
  function requireText(text:string, box:{width:number;height:number}, path:string, who:string) {
    if (!layoutText(text,box)) throw new EsignError('invalid_request',{issues:[{path,message:`The printed text for ${who} will be too small. Choose a larger box or a shorter name.`}]});
  }
  if (placement.mode === 'signature_page') {
    for (const [index,signer] of signers.entries()) requireText(formatName(signer.name),signaturePageNameBox,`signers.${index}.name`,signer.name);
    return;
  }
  for (const [index, field] of placement.fields.entries()) {
    const page = pages[field.page - 1], minimum = FIELD_BOX_PT[field.type].min;
    if (!boxFits(page,field)) throw new EsignError('field_out_of_bounds',{issues:[boxIssue(field,index,field.signer)]});
    if (field.width < minimum.width || field.height < minimum.height) throw new EsignError('invalid_request',{issues:[{path:`fields.${index}`,message:`Box ${index+1} must be at least ${minimum.width} by ${minimum.height} points. Enlarge the box.`}]});
    if (field.type === 'name') {
      const name = names.get(field.signer);
      if (name !== undefined) requireText(formatName(name),field,`fields.${index}`,name);
    } else if (field.type === 'date') requireText('2000-00-00 UTC',field,`fields.${index}`,field.signer);
  }
  assertBlanks(pages, placement.inputs ?? [], 'inputs');
}

export function createPdfEngine(): PdfEngine {
  if (!fontChecked) {
    try {
      const supported = new Set(fontCharacters());
      const sample = 'Signer 0123456789';
      const width = textWidth(sample, 12);
      if (![...sample].every(char => supported.has(char.codePointAt(0)!)) || !Number.isFinite(width) || width <= 0)
        throw new Error('Required glyphs or metrics are missing');
      nameCharacters = supported;
      fontChecked = true;
    } catch (cause) {
      throw new Error('The bundled PDF font DejaVuSans.ttf is missing or invalid. Reinstall the service.', { cause });
    }
  }
  const supported = nameCharacters!;
  return {
    async inspect(bytes) {
      return run<Awaited<ReturnType<PdfEngine['inspect']>>>('inspect', bytes);
    },
    assertPlacement,
    async assertSignatureImage(png) {
      await run<void>('signature_image', png);
    },
    async redrawLogo(png) {
      return run<RedrawnLogo>('logo', png);
    },
    assertTypedSignature(name, boxes) {
      if (!typedSignatureSupported(name, supported)) throw new EsignError('invalid_request',{issues:[{path:'signature.typedName',message:'Type a name using supported letters without symbols, or draw your signature.'}]});
      for(const box of boxes.length ? boxes : [signaturePageMarkBox]) if(!layoutText(name.normalize('NFC'),box)) throw new EsignError('invalid_request',{issues:[{path:'signature.typedName',message:'The typed name is too long to print clearly. Use a shorter name, draw your signature, or ask the sender for a larger box.'}]});
    },
    formatName, canPrintName, formatDate, formatValue, assertBlanks, assertValueFormats, layoutValues, layoutAnswers, proposeInitials,
    async assertNoWordsCovered(presented, presentedSha256, pages, blanks) {
      const places = blanks.flatMap(({ label, boxes }, index) => boxes.map((box, place) => ({ label, box, path: `blanks.${index}.boxes.${place}` })));
      const found = await run<{ box: BlankBox; words: string }[]>('words', presented, { presentedSha256, pages, boxes: places.map(({ box }) => box) });
      if (found.length) throw new EsignError('invalid_request', { issues: found.map(({ box, words }) => {
        const { path, label } = places.find(({ box: { page, x, y } }) => page === box.page && x === box.x && y === box.y)!;
        return { path, message: `The box for ${label} covers words on page ${box.page}: “${words}”. Move it or make it smaller` };
      }) });
    },
    fill: (presented, presentedSha256, lines) => run<FilledPdf>('fill', presented, { presentedSha256, lines }),
    async seal(request, signing) {
      const answers = filledIn(request), input = answers ? { ...request, filledIn: answers } : request;
      if (!signing) return run<SealedFiles>('seal', input.presented, input);
      const { signer, signedAt, signal } = signing;
      const withPlace = { ...input, signing: { reservedBytes: signer.reservedBytes, signedAt, certificate: signer.certificate } };
      // Two jobs for the worker, with no place in its queue taken while somebody else is asked for a signature.
      const sealed = await signer.sign(await run<PdfWithPlace>('seal', input.presented, withPlace), signal);
      const sealedSha256 = hash(sealed), nothing = new Uint8Array();
      signal?.throwIfAborted();
      const certificate = await signer.sign(await run<PdfWithPlace>('certificate', nothing, { ...withPlace, presented: nothing, sealedSha256 }), signal);
      return { sealed, sealedSha256, certificate, certificateSha256: hash(certificate) };
    },
  };
}
