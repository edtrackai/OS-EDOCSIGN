import { createHash, createHmac, hkdfSync } from 'node:crypto';
import { canonical } from '../canonical.js';
import { EsignError } from '../contract/index.js';
import type { AccountTx, Batch, BatchActor, BatchService, BatchStopReason, BlobStore, Caller, Clock, ErrorCode, IdGenerator, Job, Logger, OfficeBatch, PdfEngine, PrepareBatchInput, RequestOrigin, SigningService, Store, StoredBatch, StoredBatchRow } from '../contract/index.js';
import type { Languages } from '../languages/languages.js';
import { BATCH_LIMITS, checkRows, planEmails, rowContent, storageNeeded, type BatchRow } from './check.js';

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** Faults that are not the fault of the row. The batch waits, and for how long. Any other known fault is tried three times. */
const waits: Partial<Record<ErrorCode, number>> = { storage_limit: HOUR, signing_certificate_invalid: HOUR, unavailable: 60_000 };
/** A row that ended the process or failed without a reason this often is left out, and the batch goes on. */
const ROW_TRIES = 3;

export function createBatchService({ store, blobs, pdf, signing, clock, ids, logger, linkKey, accountStorageBytes, accountEmailsPerDay, languages }: {
  store: Store; blobs: Pick<BlobStore, 'size' | 'get'>; pdf: Pick<PdfEngine, 'layoutValues' | 'assertPlacement'>; signing: Pick<SigningService, 'planBatchRow' | 'sendBatchRow' | 'resendBatchRow'>;
  clock: Clock; ids: IdGenerator; logger: Logger; linkKey: Uint8Array;
  /** Zero means no limit. */
  accountStorageBytes: number; accountEmailsPerDay: number;
  /** Those that a row may name. */
  languages?: Languages;
}): BatchService {
  const time = () => clock.now().getTime(), now = () => clock.now().toISOString();
  const refuse = (message: string, path = 'rows', code: ErrorCode = 'invalid_request') => new EsignError(code, { issues: [{ path, message }] });
  // Nobody can find out from the database, by trying names and texts, who got what.
  const fingerprintKey = Buffer.from(hkdfSync('sha256', linkKey, '', 'osedocsign batch row v1', 32));
  const fingerprint = (accountId: string, templateId: string, row: BatchRow) => createHmac('sha256', fingerprintKey).update(JSON.stringify([accountId, templateId, rowContent(row)])).digest('hex');

  const actorOf = ({ apiKeyId, keyAccountId, person, signedInWith }: Caller): BatchActor =>
    ({ apiKeyId, ...(keyAccountId ? { keyAccountId } : {}), ...(person ? { person: { ...person } } : {}), ...(signedInWith ? { signedInWith } : {}) });
  const preparedIt = (caller: Caller, batch: StoredBatch) => caller.person?.id === batch.preparedBy.person?.id;
  const visible = (caller: Caller, batch: StoredBatch | null): StoredBatch => {
    if (!batch || (caller.person?.role === 'sender' && !preparedIt(caller, batch))) throw new EsignError('not_found');
    return batch;
  };
  const change = (caller: Caller, id: string, work: (tx: AccountTx, batch: StoredBatch) => Promise<StoredBatch>) => store.forAccount(caller.accountId, async tx => {
    // Refused before the lock. A wait would tell that somebody else's batch exists.
    visible(caller, await tx.getBatch(id));
    return work(tx, visible(caller, await tx.lockBatch(id)));
  });

  const enqueue = (tx: AccountTx, { accountId, id, round }: StoredBatch, row: number, runAt?: string) => tx.enqueue({ kind: 'send_batch_row', accountId, batchId: id, row, round }, runAt);
  /** Software that asked for it learns that no more will come. */
  const tell = async (tx: AccountTx, { accountId, id, endedAt }: StoredBatch, status: 'finished' | 'stopped') => tx.enqueue({ kind: 'fan_out_event', accountId,
    event: { id: ids.next('event'), type: 'batch.finished', occurredAt: endedAt!, data: { batchId: id, status, ...await tx.countBatchRows(id) } } });
  /** Goes on with the next row that waits, or finishes. Saves the batch. */
  const goOn = async (tx: AccountTx, batch: StoredBatch) => {
    const row = await tx.nextBatchRow(batch.id);
    batch.waiting = null;
    if (row === null) { batch.state = 'finished'; batch.endedAt = now(); batch.history.push({ action: 'finished', at: batch.endedAt }); await tell(tx, batch, 'finished'); }
    else await enqueue(tx, batch, row);
    await tx.updateBatch(batch);
    return batch;
  };
  const start = async (tx: AccountTx, batch: StoredBatch, action: 'confirmed' | 'continued', caller: Caller, confirmedBy: string, origin: RequestOrigin) => {
    if (!await tx.isOpen()) throw new EsignError('account_closed');
    await tx.assertBatchStart(BATCH_LIMITS.running);
    const actor = actorOf(caller), at = now();
    Object.assign(batch, { state: 'running', round: batch.round + 1, confirmed: { ...actor, at, ip: origin.ip, userAgent: origin.userAgent, agreedBy: confirmedBy }, waiting: null, stoppedFor: null, endedAt: null } satisfies Partial<StoredBatch>);
    batch.history.push({ action, at, ...actor });
    return goOn(tx, batch);
  };
  const halt = async (tx: AccountTx, batch: StoredBatch, stoppedFor: BatchStopReason | null, actor?: BatchActor) => {
    const at = now();
    Object.assign(batch, { state: 'stopped', round: batch.round + 1, waiting: null, stoppedFor, endedAt: at } satisfies Partial<StoredBatch>);
    batch.history.push({ action: 'stopped', at, ...actor });
    await tx.updateBatch(batch);
    await tell(tx, batch, 'stopped');
    return batch;
  };
  /** Asked again for each row. What is missing never reads as "still allowed". */
  const ended = async (tx: AccountTx, { id, confirmed }: StoredBatch): Promise<BatchStopReason | null> => {
    if (!await tx.isOpen()) return 'account_closed';
    const standing = await tx.batchStanding(id), key = standing?.key, member = standing?.member;
    if (confirmed?.apiKeyId) return key && key.revokedAt === null && (key.expiresAt === null || Date.parse(key.expiresAt) > time()) ? null : 'key_ended';
    return confirmed?.person && confirmed.signedInWith && member && member.removedAt === null ? null : 'person_removed';
  };

  const load = async (tx: AccountTx, { accountId }: Caller, choice: PrepareBatchInput['template']) => {
    const template = await tx.getTemplate(choice);
    if (!template) throw new EsignError('not_found');
    if (template.archived) throw new EsignError('template_archived');
    const use = { id: template.id, version: choice.version ?? template.version }, made = await tx.getTemplateVersion(use);
    const document = made && await tx.getDocument(made.documentId);
    if (!made || !document) throw new EsignError('not_found');
    return { use, made, pages: document.pages, pdfBytes: await blobs.size(accountId, document.presentedBlobKey) ?? 0 };
  };
  type Loaded = Awaited<ReturnType<typeof load>>;
  const check = async ({ accountId }: Caller, { use, made, pages }: Loaded, rows: readonly unknown[]) => {
    const result = await checkRows({ made, pages, rows, pdf, languages }), contents = result.right.map(({ row }) => row);
    return { ...result, contents, fingerprints: contents.map(row => fingerprint(accountId, use.id, row)) };
  };
  type Checked = Awaited<ReturnType<typeof check>>;
  const checkOrRefuse = async (caller: Caller, loaded: Loaded, rows: readonly unknown[]) => {
    const found = await check(caller, loaded, rows), { issues, issueCount } = found;
    if (issueCount) throw new EsignError('invalid_request', { issues, issueCount });
    return found;
  };
  /** Rows that went out before with the same texts. A sender does not learn what a colleague sent. */
  const findSentBefore = async (tx: AccountTx, { person }: Caller, rows: readonly { row: number; fingerprint: string }[], exceptBatchId?: string) => {
    const before = new Map((await tx.findSentRows(rows.map(({ fingerprint }) => fingerprint), new Date(time() - 30 * DAY).toISOString(), person?.role === 'sender' ? person.id : undefined, exceptBatchId)).map(row => [row.fingerprint, row.at]));
    return rows.flatMap(({ row, fingerprint }) => before.has(fingerprint) ? [{ row, at: before.get(fingerprint)! }] : []);
  };
  /** Only what nobody was told when the table was checked. */
  const findSentSince = async (tx: AccountTx, caller: Caller, { id, sentBefore, createdAt }: StoredBatch) => {
    const known = new Set(sentBefore);
    return (await findSentBefore(tx, caller, await tx.listFingerprints(id), id)).filter(({ row, at }) => !known.has(row) || at > createdAt);
  };
  /** Refuses what could never go out, or would take too long or too much room. */
  const admit = async (tx: AccountTx, caller: Caller, settings: Pick<StoredBatch, 'senderName' | 'expiresInDays' | 'remindEveryDays'>, { use, made, pdfBytes }: Loaded, { contents, fingerprints }: Checked) => {
    const recipients = contents.map(row => row.people.map(({ email }) => email)), at = now();
    const plan = planEmails(recipients, accountEmailsPerDay, await tx.emailsUsed(at.slice(0, 10), [...new Set(recipients.flat())]));
    if (plan.refused === 'days') throw refuse(`With the emails that batches may send in a day this would take ${plan.needed} days, and ${BATCH_LIMITS.days} is the most. Send fewer rows, or ask the operator for a larger allowance.`);
    if (plan.refused) throw refuse(plan.refused === 'address' ? 'One address is in this row more often than it may get emails from batches in a day.' : 'This row needs more emails than batches may send in a day. Ask the operator for a larger allowance.', `rows.${plan.row}`);
    const needed = storageNeeded({ rows: contents.length, signers: made.roles.length, pdfBytes, filled: !!made.blanks?.length });
    if (accountStorageBytes && await tx.storageUsed() + needed > accountStorageBytes) throw new EsignError('storage_limit');
    const sentBefore = await findSentBefore(tx, caller, fingerprints.map((fingerprint, index) => ({ row: index + 1, fingerprint })));
    const batch: StoredBatch = { id: ids.next('batch'), accountId: caller.accountId, state: 'checked', round: 0, template: use, rows: contents.length,
      contentSha256: createHash('sha256').update(canonical([use, settings, contents])).digest('hex'), ...settings, preparedBy: actorOf(caller), sentBefore: sentBefore.map(({ row }) => row), confirmed: null, waiting: null, stoppedFor: null, endedAt: null, createdAt: at, history: [] };
    return { batch, days: plan.days, sentBefore };
  };
  const save = (tx: AccountTx, batch: StoredBatch, { contents, fingerprints }: Checked) => tx.insertBatch(batch, contents.map((content, index) => ({ content, fingerprint: fingerprints[index]! })));
  const stillThere = async (tx: AccountTx, id: string) => { if ((await tx.getTemplate({ id }, 'use'))?.archived !== false) throw new EsignError('template_archived'); };
  const shown = ({ id, state, template, senderName, rows, waiting, stoppedFor, createdAt, confirmed, endedAt }: StoredBatch, counts: Batch['counts']): Batch =>
    ({ id, status: state, template, senderName, rows, counts, waiting, stoppedFor, createdAt, confirmedAt: confirmed?.at ?? null, endedAt });

  const forOffice = async (tx: AccountTx, caller: Caller, batch: StoredBatch, counts: Batch['counts']): Promise<OfficeBatch> => ({ ...shown(batch, counts), templateName: (await tx.getTemplateVersion(batch.template))?.name ?? '',
    mine: preparedIt(caller, batch), ownerName: batch.preparedBy.person?.name ?? null, contentSha256: batch.contentSha256,
    history: batch.history.map(({ action, at, person }) => ({ action, at, name: person?.name ?? null })) });

  return {
    async prepare(caller, { template, rows, common, ...settings }) {
      const given = common ? rows.map(row => row && typeof row === 'object' && !Array.isArray(row) ? { ...row, ...common } : row) : rows;
      const loaded = await store.forAccount(caller.accountId, tx => load(tx, caller, template)), found = await check(caller, loaded, given);
      if (found.issueCount) return { batch: null, issues: found.issues, issueCount: found.issueCount, wrong: found.wrong };
      return store.forAccount(caller.accountId, async tx => {
        const admitted = await admit(tx, caller, settings, loaded, found);
        await save(tx, admitted.batch, found);
        return { ...admitted, repeated: found.repeated };
      });
    },
    async planSend(caller, { template, rows }, tx) {
      const loaded = await load(tx, caller, template);
      return async () => ({ batchRows: { loaded, found: await checkOrRefuse(caller, loaded, rows) } });
    },
    async send(caller, { template: _template, rows: _rows, check: _check, senderConfirmation, ...settings }, origin, tx, checked) {
      const { loaded, found } = checked.batchRows as { loaded: Loaded; found: Checked };
      await stillThere(tx, loaded.use.id);
      const { batch, days, sentBefore } = await admit(tx, caller, settings, loaded, found);
      await save(tx, batch, found);
      await start(tx, batch, 'confirmed', caller, senderConfirmation!.confirmedBy, origin);
      return { batch: shown(batch, await tx.countBatchRows(batch.id)), days, sentBefore };
    },
    async checkOnly(caller, { template, rows, check: _check, senderConfirmation: _confirmation, ...settings }) {
      const loaded = await store.forAccount(caller.accountId, tx => load(tx, caller, template)), found = await checkOrRefuse(caller, loaded, rows);
      const { days, sentBefore } = await store.forAccount(caller.accountId, tx => admit(tx, caller, settings, loaded, found));
      return { batch: null, days, sentBefore };
    },
    view: (caller, id) => store.forAccount(caller.accountId, async tx => shown(visible(caller, await tx.getBatch(id)), await tx.countBatchRows(id))),
    listRows: (caller, id, { status, limit, cursor }) => store.forAccount(caller.accountId, async tx => {
      visible(caller, await tx.getBatch(id));
      const data = await tx.listBatchRows(id, { status, after: Number(cursor ?? 0), limit: limit + 1 }), more = data.length > limit;
      if (more) data.pop();
      return { data, nextCursor: more ? String(data.at(-1)!.row) : null };
    }),

    confirm: (caller, id, { contentSha256, confirmedBy }, origin) => change(caller, id, async (tx, batch) => {
      if (!preparedIt(caller, batch)) throw new EsignError('not_found');
      if (batch.contentSha256 !== contentSha256) throw refuse('This is not what was checked. Check the table again.', 'contentSha256', 'invalid_state');
      // Pressed twice, or the first answer was lost.
      if (batch.state !== 'checked') return batch;
      await stillThere(tx, batch.template.id);
      // The same table can be open twice. Waits for a start that is not saved yet, and then sees it.
      await tx.assertBatchStart(BATCH_LIMITS.running);
      const newer = (await findSentSince(tx, caller, batch)).length;
      if (newer) throw refuse(`${newer === 1 ? 'One of these documents was' : newer + ' of these documents were'} sent with the same texts since you checked the table. Nothing was sent now. Go back and check it again.`, 'rows', 'invalid_state');
      return start(tx, batch, 'confirmed', caller, confirmedBy, origin);
    }),
    stop: (caller, id) => change(caller, id, async (tx, batch) => {
      if (batch.state === 'checked') throw new EsignError('invalid_state');
      return batch.state === 'running' ? halt(tx, batch, null, actorOf(caller)) : batch;
    }),
    continue: (caller, id, { confirmedBy, evenIfSentBefore }, origin) => change(caller, id, async (tx, batch) => {
      if (!preparedIt(caller, batch)) throw new EsignError('not_found');
      if (batch.state === 'running') return batch;
      if (batch.state === 'checked') throw new EsignError('invalid_state');
      // As in `confirm`. Somebody may have sent the rest with another table, while this one was stopped.
      await tx.assertBatchStart(BATCH_LIMITS.running);
      const left = evenIfSentBefore ? [] : await findSentSince(tx, caller, batch);
      await tx.retryBatchRows(id, now(), left.map(({ row }) => row));
      if (await tx.nextBatchRow(id) === null) throw refuse(left.length ? 'The documents that are left went out with another table since. Nothing was sent now.' : 'Everything that can be sent was sent.', 'rows', 'invalid_state');
      return start(tx, batch, 'continued', caller, confirmedBy, origin);
    }),
    get: (caller, id) => store.forAccount(caller.accountId, async tx => ({ batch: visible(caller, await tx.getBatch(id)), counts: await tx.countBatchRows(id) })),

    listForOffice: (caller, cursor) => store.forAccount(caller.accountId, async tx => {
      const found = await tx.listBatches({ personId: caller.person?.role === 'sender' ? caller.person.id : undefined, cursor, limit: 26 }), more = found.length > 25;
      if (more) found.pop();
      const data = [];
      for (const { batch, counts } of found) data.push(await forOffice(tx, caller, batch, counts));
      return { data, nextCursor: more ? data.at(-1)!.id : null };
    }),
    getForOffice: (caller, id) => store.forAccount(caller.accountId, async tx => {
      const batch = visible(caller, await tx.getBatch(id)), rows = await tx.listOfficeBatchRows(id);
      if (batch.state === 'stopped' || batch.state === 'finished') { const since = new Map((await findSentSince(tx, caller, batch)).map(({ row, at }) => [row, at])); for (const each of rows) each.sentBefore = since.get(each.row) ?? null; }
      return { batch: await forOffice(tx, caller, batch, await tx.countBatchRows(id)), rows };
    }),
    async look(caller, id, row, tx) {
      const batch = visible(caller, await tx.getBatch(id)), found = batch.state === 'checked' ? await tx.getBatchRow(id, row) : null;
      if (!found?.content) throw new EsignError('not_found');
      const made = await signing.planBatchRow(caller, batch, found.content, tx);
      if (made) return async () => (await made()).bytes;
      const { documentId } = (await tx.getTemplateVersion(batch.template))!, { presentedBlobKey } = (await tx.getDocument(documentId))!;
      return async () => { const bytes = await blobs.get(caller.accountId, presentedBlobKey); if (!bytes) throw new EsignError('not_found'); return bytes; };
    },

    async runRow({ accountId, batchId, row, round }: Extract<Job, { kind: 'send_batch_row' }>, signal, tries = 1) {
      /** With the batch locked until the end, and only while this row of this round still has to be sent. Otherwise there is nothing to do. */
      const whileWaiting = <T>(work: (tx: AccountTx, batch: StoredBatch, found: StoredBatchRow) => Promise<T>) => store.forAccount(accountId, async tx => {
        const batch = await tx.lockBatch(batchId);
        if (batch?.state !== 'running' || batch.round !== round) return null;
        const found = await tx.getBatchRow(batchId, row);
        return found?.state === 'waiting' ? work(tx, batch, found) : null;
      });
      const leaveOut = async (reason: string) => {
        logger.warn('batch_row_failed', { batchId });
        await whileWaiting(async (tx, batch) => {
          await tx.endBatchRow(batchId, row, { state: 'failed', reason }, now());
          await goOn(tx, batch);
        });
      };
      const wait = async (reason: ErrorCode, until: string) => {
        logger.warn('batch_waits', { batchId, code: reason });
        await whileWaiting(async (tx, batch) => {
          const since = batch.waiting?.reason === reason ? batch.waiting.since : now(), waited = time() - Date.parse(since);
          // A busy service is over sooner. After an hour it is this row, whose PDF takes too long or too much memory every time.
          if (reason === 'unavailable' && waited >= HOUR) { await tx.endBatchRow(batchId, row, { state: 'failed', reason }, now()); await goOn(tx, batch); return; }
          if (waited >= BATCH_LIMITS.waitDays * DAY) { await halt(tx, batch, reason); return; }
          batch.waiting = { reason, since, until };
          await enqueue(tx, batch, row, until);
          await tx.updateBatch(batch);
        });
      };
      const callerOf = ({ confirmed }: StoredBatch): Caller => { const { at: _at, ip: _ip, userAgent: _userAgent, agreedBy: _agreedBy, ...actor } = confirmed!; return { accountId, scopes: [], ...actor }; };

      if (tries > ROW_TRIES) return leaveOut('interrupted');
      try {
        const planned = await whileWaiting(async (tx, batch, { requestId, content }) => {
          const reason = await ended(tx, batch);
          if (reason) { await halt(tx, batch, reason); return null; }
          // Its texts were erased after 30 days.
          if (!content && !requestId) { await tx.endBatchRow(batchId, row, { state: 'failed', reason: 'erased' }, now()); await goOn(tx, batch); return null; }
          return { work: requestId ? null : await signing.planBatchRow(callerOf(batch), batch, content!, tx) };
        });
        if (!planned) return;
        // The PDF is made outside of any transaction, so stopping never waits for it.
        const filled = await planned.work?.();
        signal?.throwIfAborted();
        await whileWaiting(async (tx, batch, { requestId, content }) => {
          const reason = await ended(tx, batch);
          if (reason) { await halt(tx, batch, reason); return; }
          const caller = callerOf(batch), { ip, userAgent } = batch.confirmed!;
          if (requestId) await signing.resendBatchRow(caller, requestId, { ip, userAgent }, tx);
          const made = requestId ?? await signing.sendBatchRow(caller, batch, row, content!, { ip, userAgent }, tx, filled);
          await tx.endBatchRow(batchId, row, { state: 'sent', requestId: made }, now());
          await goOn(tx, batch);
          signal?.throwIfAborted();
        });
      } catch (error) {
        signal?.throwIfAborted();
        const code = error instanceof EsignError ? error.code : 'internal_error';
        if (code === 'invalid_request') return leaveOut(code);
        if (code === 'email_limit') { const midnight = clock.now(); midnight.setUTCHours(24, 0, 0, 0); return wait(code, midnight.toISOString()); }
        if (waits[code]) return wait(code, new Date(time() + waits[code]).toISOString());
        if (tries < ROW_TRIES) throw error;
        logger.error('batch_row_error', { batchId, error });
        await leaveOut(code);
      }
    },
    async stopAll() {
      let count = 0;
      for (let found; (found = await store.system.listRunningBatches(100)).length;) for (const { accountId, batchId } of found) await store.forAccount(accountId, async tx => {
        const batch = await tx.lockBatch(batchId);
        if (batch?.state === 'running') { await halt(tx, batch, 'restored'); count++; }
      });
      return count;
    },
    async stopAccount(accountId) {
      for (const id of await store.forAccount(accountId, tx => tx.listRunning())) await store.forAccount(accountId, async tx => {
        const batch = await tx.lockBatch(id);
        // It can have been opened again since then.
        if (batch?.state === 'running' && !await tx.isOpen()) await halt(tx, batch, 'account_closed');
      });
    },
    async wakeIdle(limit) {
      let count = 0;
      for (const { accountId, batchId } of await store.system.listIdleBatches(limit)) {
        try {
          await store.forAccount(accountId, async tx => {
            const batch = await tx.lockBatch(batchId);
            if (batch?.state !== 'running' || await tx.batchHasWork(batchId)) return;
            batch.round++;
            await goOn(tx, batch);
            count++;
          });
        } catch (error) { logger.error('batch_wake_failed', { batchId, error }); }
      }
      return count;
    },
  };
}
