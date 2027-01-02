import { createHash, randomBytes } from 'node:crypto';
import express from 'express';
import type { Server } from 'node:http';
import { serve } from '../../server.js';
import { vi, type Mock } from 'vitest';
import { LIMITS } from '../../contract/index.js';
import type { FileDownload, AccountService, AccountTx, ApiScope, BatchService, Caller, CreateSignatureRequestInput, IdempotencyRecord, OfficeSessionService, RequestOrigin, SigningService, Store, StoredRequest, TemplateService, WebhookService, UploadAnswer } from '../../contract/index.js';
import { createProofSigner } from '../../keys/proof.js';
import { createApiKeyService } from '../../keys/index.js';
import { createLookService } from '../../look/index.js';
import { createOfficeSessionService } from '../../office/index.js';
import type { DownloadTimeouts } from '../downloads.js';
import { createHttpApp, type LinkBodyLimits, type OfficeLimits, type OfficeUploadLimits } from '../index.js';

export const id = 'req_' + 'a'.repeat(26);
export const token = randomBytes(32).toString('base64url');
export const secondKey = 'esk_' + randomBytes(32).toString('base64url');
export const revokedKey = 'esk_' + randomBytes(32).toString('base64url');
export const expiredKey = 'esk_' + randomBytes(32).toString('base64url');
export const apiKey = 'esk_' + randomBytes(32).toString('base64url');
export const sameAccountKey = 'esk_' + randomBytes(32).toString('base64url');
export const thirdKey = 'esk_' + randomBytes(32).toString('base64url');
export const fourthKey = 'esk_' + randomBytes(32).toString('base64url');
export const fifthKey = 'esk_' + randomBytes(32).toString('base64url');

export function fileDownload(bytes:Uint8Array):FileDownload {
  return {size:bytes.byteLength,pieces:{async *[Symbol.asyncIterator](){
    for(let offset=0;offset<bytes.byteLength;offset+=LIMITS.downloadPieceBytes)
      yield bytes.subarray(offset,offset+LIMITS.downloadPieceBytes);
  }}};
}
interface Fixture {
  baseUrl: string;
  server: Server;
  requestAccounts: Map<string, string>;
  failFinish(): void;
  reserveUpload(key:string,fingerprint:string):void;
  failReadiness(): void;
  advanceMinutes(minutes: number): void;
  transactionAttempts(): number;
  requests: Map<string, StoredRequest>;
  call(path: string, init?: RequestInit): Promise<Omit<Response, 'json'> & { json(): Promise<any> }>;
  signing: {
    uploadDocument: Mock<(caller:Caller,input:{filename:string;bytes:Uint8Array},answer?:UploadAnswer) => Promise<{ id: string }>>;
    createRequest: Mock<(caller: Caller, input: CreateSignatureRequestInput, origin: RequestOrigin, tx?: AccountTx) => Promise<{ id: string }>>;
    getDocument: Mock<() => Promise<{ id: string }>>;
    listRequests: Mock<() => Promise<{ data: { title: string }[]; nextCursor: null }>>;
    openSigning: Mock<(requestId: string, token: string, origin: RequestOrigin) => Promise<{ title: string }>>;
    readFile: Mock<SigningService['readFile']>;
    readSigningDocument: Mock<SigningService['readSigningDocument']>;
    readPlacementDocument: Mock<SigningService['readPlacementDocument']>;
    keepPlacement: Mock;
    openFiles: Mock;
    readSignedFile: Mock<SigningService['readSignedFile']>;
    submitSignature: Mock<() => Promise<void>>;
    previewAnswers: Mock;
    saveOfficePlacement: Mock;
    sendOfficeRequest: Mock;
    listOfficeRequests: Mock;
  };
  rotateSecret: Mock;
  logger: { error: Mock; info: Mock; warn: Mock };
  counters: Map<string, number>;
  records: Map<string, IdempotencyRecord>;
  close(): Promise<void>;
}
export async function fixture(scopes: ApiScope[] = ['documents:write', 'documents:read', 'requests:write', 'requests:read', 'webhooks:manage'], downloadTimeouts?: DownloadTimeouts, serverOptions?: { inactivityMs?: number; storeClosed?: ()=>void; linkBodyLimits?: LinkBodyLimits; officeBodyLimits?: OfficeLimits; officeAnswerLimits?: OfficeLimits; officeUploadLimits?: OfficeUploadLimits; office?: OfficeSessionService; trustProxy?: number; proxySecret?: string }): Promise<Fixture> {
  let failFinish = false;
  let failReadiness = false;
  let attempts = 0;
  const records = new Map<string, IdempotencyRecord>();
  const requests = new Map<string, StoredRequest>();
  const requestAccounts = new Map([[id, 'account']]);
  const reservations = new Map<string, number>();
  const locks = new Map<string, Promise<void>>();
  const counters = new Map<string, number>();
  const signing = {
    uploadDocument: vi.fn(async (_caller:Caller,_input:{filename:string;bytes:Uint8Array},_answer?:UploadAnswer) => ({ id: 'doc_' + 'a'.repeat(26) })),
    createRequest: vi.fn(async (caller: Caller, _input: CreateSignatureRequestInput, _origin: RequestOrigin, tx?: AccountTx) => {
      if (!tx) throw new Error('Missing caller transaction');
      const request = { id: 'req_' + randomBytes(13).toString('hex') };
      await tx.insertRequest({ accountId: caller.accountId, request } as StoredRequest);
      return request;
    }),
    listRequests: vi.fn(async () => ({ data: [] as { title: string }[], nextCursor: null })),
    getDocument: vi.fn(async () => ({ id: 'doc_' + 'a'.repeat(26) })),
    signingOutcome: vi.fn<SigningService['signingOutcome']>(async()=>({title:'Document',senderName:'Sender',signerName:'Signer',
      signerStatus:'invited',signedAt:null,declinedAt:null,requestStatus:'in_progress',endedAt:null,completionFailed:false})),
    openSigning: vi.fn(async (_requestId: string, _token: string, _origin: RequestOrigin) => ({ title: 'Document' })),
    keepPlacement: vi.fn(async () => ({title:'Placement'})),
    openFiles: vi.fn(async () => ({title:'Files'})),
    readSignedFile: vi.fn<SigningService['readSignedFile']>(async () => fileDownload(Buffer.from('{}'))),
    submitSignature: vi.fn(async () => {}),
    previewAnswers: vi.fn(async () => ({lines:[],issues:[]})),
    saveOfficePlacement: vi.fn(async () => ({title:'Document'})),
    sendOfficeRequest: vi.fn(async () => ({title:'Document'})),
    listOfficeRequests: vi.fn(async (_caller: Caller) => ({data:[] as {title:string}[],nextCursor:null})),
    readFile: vi.fn<SigningService['readFile']>(async () => fileDownload(new Uint8Array([1, 2, 3]))),
    readSigningDocument: vi.fn<SigningService['readSigningDocument']>(async () => fileDownload(new Uint8Array([1, 2, 3]))),
    readPlacementDocument: vi.fn<SigningService['readPlacementDocument']>(async () => fileDownload(new Uint8Array([1, 2, 3]))),
  };
  const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
  let now = Date.parse('2026-01-01T00:00:00Z');
  const clock = { now: () => new Date(now) };
  const credentials = [apiKey, secondKey, revokedKey, expiredKey, sameAccountKey, thirdKey, fourthKey, fifthKey].map((value, index) => ({
    id: 'key-' + index,
    accountId: index === 1 ? 'second-account' : index >= 5 ? 'account-' + index : 'account',
    keyHash: createHash('sha256').update(value).digest('hex'),
    label: 'Example', scopes, createdAt: '2025-01-01T00:00:00Z',
    revokedAt: index === 2 ? '2025-12-31T00:00:00Z' : null,
    expiresAt: index === 3 ? '2025-12-31T00:00:00Z' : null,
  }));
  const store = {
    system: { findAccountForRequest: async (requestId: string) => requestAccounts.get(requestId) ?? null, findApiKeyByHash: async (hash: string) => credentials.find(key => key.keyHash === hash) ?? null, hitRateLimit: async (key: string, limit: number) => {
      const count = (counters.get(key) ?? 0) + 1;
      counters.set(key, count);
      return count <= limit;
    } },
    ping: async () => {if(failReadiness)throw new Error("Database unavailable");},
    async forAccount<T>(account: string, work: (tx: AccountTx) => Promise<T>): Promise<T> {
      attempts++;
      const previousLock = locks.get(account);
      let release!: () => void;
      const lock = new Promise<void>(resolve => { release = resolve; });
      locks.set(account, lock);
      await previousLock;
      const prefix = account + ':';
      const localRecords = new Map([...records].filter(([key]) => key.startsWith(prefix))
        .map(([key, record]) => [key, structuredClone(record)]));
      const localReservations = new Map([...reservations].filter(([key]) => key.startsWith(prefix)));
      const pendingRequests = new Map<string, StoredRequest>();
      try {
        const result = await work({
          async beginIdempotent(key: string, fingerprint: string, instant: string, owner?:string) {
            const full = prefix + key;
            const previous = localRecords.get(full);
            const started = localReservations.get(full) ?? 0;
            if (previous && (previous.fingerprint !== fingerprint || previous.response ||
                Date.parse(instant) - started < 600_000)) return previous;
            localRecords.set(full, { fingerprint, response: null, ...(owner?{owner}:{}) });
            localReservations.set(full, Date.parse(instant));
            return null;
          },
          async finishIdempotent(key: string, response: IdempotencyRecord['response'],owner?:string) {
            if (failFinish) {
              failFinish = false;
              throw new Error('Database unavailable');
            }
            const record=localRecords.get(prefix+key)! as IdempotencyRecord & {owner?:string};
            if(record.owner!==owner||record.response)throw new Error('Reservation lost');
            record.response=response;
          },
          async abandonIdempotent(key: string,owner?:string) {
            const record=localRecords.get(prefix+key) as (IdempotencyRecord & {owner?:string})|undefined;
            if(!record||record.owner!==owner||record.response)return;
            localRecords.delete(prefix + key);
            localReservations.delete(prefix + key);
          },
          async insertRequest(record: StoredRequest) {
            pendingRequests.set(record.request.id, record);
          },
        } as unknown as AccountTx);
        for (const key of records.keys()) if (key.startsWith(prefix)) records.delete(key);
        for (const key of reservations.keys()) if (key.startsWith(prefix)) reservations.delete(key);
        for (const [key, record] of localRecords) records.set(key, record);
        for (const [key, instant] of localReservations) reservations.set(key, instant);
        for (const [key, record] of pendingRequests) requests.set(key, record);
        return result;
      } finally {
        release();
        if (locks.get(account) === lock) locks.delete(account);
      }
    },
  } as unknown as Store;
  const keys = createApiKeyService({ store, clock, ids: { next: () => { throw new Error('Unexpected creation'); } } });
  const pages = express.Router();
  pages.get('/stand-in', (_req, res) => res.send('page'));
  const rotateSecret = vi.fn(async () => ({secret:'test'}));
  const atomicSigning = {...signing, async uploadDocument(caller:Caller,input:{filename:string;bytes:Uint8Array},answer?:UploadAnswer){
    const result=await signing.uploadDocument(caller,input,answer);
    if(answer)await store.forAccount(caller.accountId,tx=>tx.finishIdempotent(answer.key,{status:answer.status,body:result},answer.owner));
    return result;
  }};
  const looks = createLookService({ store, logger, pdf: { redrawLogo: () => { throw new Error('Unexpected logo'); } } });
  const office = serverOptions?.office ?? createOfficeSessionService({ store, clock, ids: { next: () => { throw new Error('Unexpected creation'); } }, baseUrl: 'http://localhost', checkStart: () => { throw new Error('Unexpected start'); }, looks });
  const app = createHttpApp({ signing: atomicSigning as unknown as SigningService, keys, office, accounts: { isClosed: async () => false } as unknown as AccountService, templates: {} as unknown as TemplateService, batches: {} as unknown as BatchService, looks, store,
    webhooks: {rotateSecret} as unknown as WebhookService, proofSigner:createProofSigner(randomBytes(32)), pages, logger, clock, downloadTimeouts, linkBodyLimits:serverOptions?.linkBodyLimits,
    officeBodyLimits:serverOptions?.officeBodyLimits, officeAnswerLimits:serverOptions?.officeAnswerLimits, officeUploadLimits:serverOptions?.officeUploadLimits, trustProxy:serverOptions?.trustProxy, proxySecret:serverOptions?.proxySecret });
  const service = serverOptions && await serve(app, 0, { ping: async () => {}, close: async () => {serverOptions.storeClosed?.();} },
    { start() {}, async stop() {} }, logger, 1000, serverOptions.inactivityMs);
  const server = service ? service.server : app.listen(0, '127.0.0.1');
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No address');
  const baseUrl = 'http://127.0.0.1:' + address.port;
  const call = (path: string, init: RequestInit = {}) => fetch(baseUrl + path, {
    ...init, headers: { authorization: 'Bearer ' + apiKey, ...init.headers },
  }) as Promise<Omit<Response, "json"> & { json(): Promise<any> }>;
  return { baseUrl, server, requestAccounts, call, signing, rotateSecret, logger, counters, records, requests, transactionAttempts: () => attempts, advanceMinutes: minutes => { now += minutes * 60_000; }, failFinish: () => { failFinish = true; }, reserveUpload:(key,fingerprint)=>{records.set('account:'+key,{fingerprint,response:null});reservations.set('account:'+key,now);}, failReadiness:()=>{failReadiness=true;}, close: () => service ? service.close() : new Promise<void>(resolve => server.close(() => resolve())) };
}
