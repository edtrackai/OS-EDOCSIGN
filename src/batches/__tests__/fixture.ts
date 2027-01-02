import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import pg from 'pg';
import { PDFDocument } from 'pdf-lib';
import type { Caller, EmailMessage, Job, OfficePerson } from '../../contract/index.js';
import type { Languages } from '../../languages/languages.js';
import { createSigningService, realIds } from '../../lifecycle/index.js';
import { createPdfEngine } from '../../pdf/index.js';
import { createPostgresBlobStore, createPostgresStore } from '../../store/index.js';
import { database } from '../../store/__tests__/database.js';
import { createTemplateService } from '../../templates/index.js';
import { createWorker } from '../../worker/index.js';
import { createBatchService } from '../index.js';

export const origin = { ip: '192.0.2.7', userAgent: 'Office browser' };
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

/** The parts that work on batches, on a database that is there already. A process of its own uses it too. */
export async function services({ serviceUrl, linkKey, now, emails = 1000, storage = 0, gate = async () => {}, leaseSeconds = 60, languages }: {
  serviceUrl: string; linkKey: Uint8Array; now: () => Date; emails?: number; storage?: number; leaseSeconds?: number; languages?: Languages;
  /** Called at each step of a row, so that a test can hold or end it there. */
  gate?: (step: 'planned' | 'filled' | 'saved' | 'committed') => Promise<void>;
}) {
  const real = await createPostgresStore(serviceUrl), blobs = await createPostgresBlobStore(serviceUrl), mail: EmailMessage[] = [], errors: Record<string, unknown>[] = [];
  let refuseMail = false, calls = 0;
  const key = generateKeyPairSync('ed25519'), clock = { now }, engine = createPdfEngine();
  const logger = { info() {}, warn() {}, error(label: string, fields?: object) { errors.push({ label, ...fields }); } };
  // The real texts and boxes, and a quick PDF.
  const pdf = { ...engine, async fill(bytes: Uint8Array, _sha: string, lines: unknown) {
    await gate('planned');
    const presented = Buffer.from(JSON.stringify([sha256(bytes), lines]));
    return { pages: [{ widthPt: 595, heightPt: 842 }], presented, presentedSha256: sha256(presented) };
  } } as typeof engine;
  const signing = createSigningService({ languages, store: real, blobs, pdf, clock, ids: realIds, logger, linkKey, baseUrl: 'https://example.com', accountStorageBytes: storage, accountEmailsPerDay: emails,
    proofSigner: { keys: () => [], sign: payload => sign(null, payload, key.privateKey).toString('base64url') },
    mailer: { async send(message) { if (refuseMail) throw Object.assign(new Error('Refused'), { responseCode: 550, code: 'EENVELOPE' }); mail.push(message); } } });
  const held = { ...signing, async sendBatchRow(...args: Parameters<typeof signing.sendBatchRow>) { await gate('filled'); const id = await signing.sendBatchRow(...args); await gate('saved'); return id; } };
  const batches = createBatchService({ languages, store: real, blobs, pdf, signing: held, clock, ids: realIds, logger, linkKey, accountStorageBytes: storage, accountEmailsPerDay: emails });
  const worker = createWorker({ system: real.system, signing, batches: { wakeIdle: batches.wakeIdle, async runRow(...args) { await batches.runRow(...args); calls++; await gate('committed'); } },
    webhooks: { async runFanOut() {}, async runDelivery() {} }, clock, logger, retryDelaySeconds: () => null, leaseSeconds });
  return { store: real, blobs, signing, batches, worker, mail, errors, clock, calls: () => calls, refuseMail: (on: boolean) => { refuseMail = on; }, close: async () => { await real.close(); await blobs.close(); } };
}

export async function batchFixture(options: { emails?: number; storage?: number; blanks?: boolean; languages?: Languages; gate?: Parameters<typeof services>[0]['gate'] } = {}) {
  const db = await database(), admin = new pg.Client({ connectionString: db.adminUrl }), linkKey = randomBytes(32);
  await admin.connect();
  let instant = Date.parse('2027-01-04T09:00:00Z');
  const now = () => new Date(instant), s = await services({ serviceUrl: db.serviceUrl, linkKey, now, ...options });
  const accountId = realIds.next('account'), at = now().toISOString();
  await s.store.system.insertAccount({ id: accountId, name: 'Lettings', createdAt: at });
  const key = async (owner = accountId) => {
    const id = realIds.next('apiKey');
    await s.store.forAccount(owner, tx => tx.insertApiKey({ id, accountId: owner, label: 'Key', keyHash: sha256(id), scopes: [], createdAt: at, expiresAt: null, revokedAt: null }));
    return id;
  };
  const caller: Caller = { accountId, apiKeyId: await key(), scopes: [] };
  /** Somebody in the screens of connected software. */
  const person = (id: string, role: 'sender' | 'manager' = 'sender', more: Partial<OfficePerson> = {}): Caller => ({ ...caller, person: { id, name: id + ' Person', ...more, role } });
  const file = await PDFDocument.create();
  file.addPage([595, 842]);
  const document = await s.signing.uploadDocument(caller, { filename: 'Letter.pdf', bytes: await file.save() });
  const box = (y: number) => ({ page: 1, x: 50, y, width: 200, height: 40 }), templates = createTemplateService({ store: s.store, blobs: s.blobs, pdf: createPdfEngine(), clock: s.clock, ids: realIds });
  const template = await templates.create(caller, { name: 'Letter', documentId: document.id, title: 'Yearly letter', expiresInDays: 30, remindEveryDays: null, message: '',
    roles: [{ key: 'tenant', label: 'Tenant', order: 1 }, { key: 'landlord', label: 'Landlord', order: 2 }],
    placement: { mode: 'fields', fields: [{ ...box(600), signer: 'tenant', type: 'signature' }, { ...box(700), signer: 'landlord', type: 'signature' }] },
    ...(options.blanks === false ? {} : { blanks: [{ key: 'rent', label: 'Rent', kind: 'money', symbol: '£', required: true, size: 11, boxes: [{ ...box(100), height: 20 }] }] }) } as never);
  const row = (n: number, landlord = `landlord${n}@example.com`) => ({ people: [{ role: 'tenant', name: 'Tenant ' + n, email: `tenant${n}@example.com` }, { role: 'landlord', name: 'Landlord', email: landlord }], ...(options.blanks === false ? {} : { values: { rent: 900 + n + '.00' } }) });
  const rows = (count: number, landlord?: string) => Array.from({ length: count }, (_, n) => row(n + 1, landlord));
  const prepare = async (by: Caller, given: unknown[]) => {
    const made = await s.batches.prepare(by, { template: { id: template.id }, senderName: 'Example Lettings', rows: given });
    if (!made.batch) throw new Error(JSON.stringify(made.issues));
    return made;
  };
  const run = async (by: Caller, given: unknown[]) => {
    const { batch } = await prepare(by, given);
    return s.batches.confirm(by, batch.id, { contentSha256: batch.contentSha256, confirmedBy: 'Olga Office' }, origin);
  };
  const query = async <T = any>(sql: string, args: unknown[] = []) => (await admin.query(sql, args)).rows as T[];
  return { ...s, db, admin, linkKey, accountId, caller, key, person, templates, template, document, row, rows, prepare, run, query, now,
    advance: (ms: number) => { instant += ms; },
    /** What waits for a later time is due now, as if that time had come. */
    due: () => query('UPDATE esign.jobs SET due=now() WHERE due>now()'),
    /** Works until nothing of these kinds is due. */
    async work(kinds: readonly Job['kind'][] = ['send_batch_row'], most = 1000) { let count = 0; while (count < most && await s.worker.tick(kinds)) count++; return count; },
    /** The rows of the requests that were made, in the order of their making. */
    made: async (id: string) => (await query("SELECT (data->'batch'->>'row')::int AS row FROM esign.requests WHERE data->'batch'->>'id'=$1 ORDER BY data->'request'->>'createdAt',1", [id])).map(({ row }) => row as number),
    chains: async (id: string) => (await query("SELECT count(*)::int AS n FROM esign.jobs WHERE data->>'batchId'=$1", [id]))[0].n as number,
    close: async () => { await s.close(); await admin.end(); await db.close(); } };
}
