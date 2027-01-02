import { EsignError, idSchema } from '../contract/index.js';
import type { AccountService, AccountStanding, BatchService, Caller, Clock, Logger, SigningService, Store, StoredClosure } from '../contract/index.js';
import { productOf } from '../keys/index.js';

/** Requests of one account that are cancelled, and steps of one erase, before the next account gets its turn. */
const TURN = { requests: 50, steps: 20 };

/** What happens when a customer leaves. Each call only writes down what is wanted. `work` does the rest in small pieces that can be repeated. */
export function createAccountService({ store, signing, batches, clock, logger, eraseAfterDays }: {
  store: Store; signing: Pick<SigningService, 'cancelForClosure'>; batches: Pick<BatchService, 'stopAccount'>; clock: Clock; logger: Logger; eraseAfterDays: number;
}): AccountService {
  const refuse = (code: 'invalid_state' | 'invalid_request', path: string, message: string) => new EsignError(code, { issues: [{ path, message }] });
  const statusOf = (closure: StoredClosure | null): AccountStanding['status'] => !closure ? 'open' : closure.erasedAt ? 'erased' : closure.eraseStarted ? 'erasing' : 'closed';
  /** The numbers are worked out from every request, so only for an account that is closed, or when the operator asks. */
  const standing = (id: string, reference: string | null, count = false) => store.forAccount(id, async (tx): Promise<AccountStanding> => {
    const closure = await tx.getClosure(), status = statusOf(closure);
    const { closedAt = null, requests = null, eraseAt = null, erasedAt = null } = closure ?? {};
    if (status === 'erased') return { id, reference: null, name: null, status, closedAt, requests, eraseAt, erasedAt, documents: closure!.documents ?? 0, finished: null, open: null, lastSentAt: null, fileLinksUntil: null };
    const { name } = await tx.getAccount();
    const summary = closure || count ? await tx.summariseAccount() : { documents: null, finished: null, open: null, lastSentAt: null, fileLinksUntil: null };
    // While it is being erased the numbers get smaller. This one was counted at the beginning.
    return { id, reference, name, status, closedAt, requests, eraseAt, erasedAt, ...summary, documents: closure?.documents ?? summary.documents };
  });
  const resolve = async (caller: Caller, reference: string) => {
    const id = await store.forAccount(productOf(caller), tx => tx.findCustomer(reference));
    if (id === null) throw new EsignError('account_unknown');
    return id;
  };
  const endAccess = async (id: string) => {
    await store.forAccount(id, tx => tx.endAllAccess(clock.now().toISOString()));
    await batches.stopAccount(id);
  };
  const close = async (id: string, requests: 'finish' | 'cancel', by: string) => {
    const result = await store.forAccount(id, tx => tx.closeAccount(requests, by));
    if (result === 'missing') throw new EsignError('not_found');
    if (result === 'product') throw refuse('invalid_state', 'account', 'This account belongs to software that has customers of its own here. End its key instead.');
    // The database refuses everything new already. When this does not get to its end, `work` does it.
    try { await endAccess(id); } catch (error) { logger.warn('account_not_settled', { accountId: id, error }); }
  };
  const reopen = async (id: string, evenErased: boolean) => {
    // Otherwise a session or a batch that did not end yet would go on.
    if (!await store.forAccount(id, tx => tx.getClosure())) return;
    await endAccess(id);
    if (!await store.forAccount(id, tx => tx.reopenAccount(evenErased)) && await store.forAccount(id, tx => tx.getClosure()))
      throw refuse('invalid_state', 'account', 'The erase of this account has begun, so it cannot be opened again.');
  };
  const erase = async (id: string, input: { name: string; by: string; days: number; endFileLinks: boolean }) => {
    switch (await store.forAccount(id, tx => tx.planErase(input))) {
      case 'open': throw refuse('invalid_state', 'account', 'Close the account first.');
      case 'product': throw refuse('invalid_state', 'account', 'This account belongs to software that has customers of its own here.');
      case 'name': throw refuse('invalid_request', 'name', 'This is not the name of the account. Nothing will be erased.');
      case 'requests': throw refuse('invalid_state', 'requests', 'Some requests are still out for signing or being finished. Close the account again with requests set to cancel, or wait until they have ended.');
    }
  };
  const settle = async (accountId: string, signal?: AbortSignal) => {
    const closure = await store.forAccount(accountId, tx => tx.getClosure());
    if (!closure || closure.settled) return false;
    await endAccess(accountId);
    const open = closure.requests === 'cancel' ? await store.forAccount(accountId, tx => tx.listUnfinished(TURN.requests)) : [];
    let failed = false;
    for (const requestId of open) {
      if (signal?.aborted) return false;
      try { await signing.cancelForClosure(accountId, requestId, closure.closedBy); }
      catch (error) { failed = true; logger.error('account_not_settled', { accountId, requestId, error }); }
    }
    if (failed) return false;
    if (open.length === TURN.requests) return true;
    await store.forAccount(accountId, tx => tx.settleClosure(closure.requests));
    return false;
  };

  return {
    async find(caller, reference) {
      const product = productOf(caller), id = await store.forAccount(product, tx => tx.findCustomer(reference));
      if (id !== null) return standing(id, reference);
      if (!idSchema('account').safeParse(reference).success) throw new EsignError('account_unknown');
      // By its id. Somebody else's account is as unknown as one that was never there.
      const own = await store.forAccount(product, tx => tx.findReference(reference));
      if (own === null && (await store.forAccount(reference, tx => tx.getClosure()))?.productId !== product) throw new EsignError('account_unknown');
      return standing(reference, own);
    },
    async close(caller, reference, { requests }) {
      const id = await resolve(caller, reference);
      await close(id, requests, caller.apiKeyId!);
      return standing(id, reference);
    },
    async reopen(caller, reference) {
      const id = await resolve(caller, reference);
      await reopen(id, false);
      return standing(id, reference);
    },
    async erase(caller, reference, { accountId, name, endFileLinks }) {
      const id = await resolve(caller, reference);
      if (id !== accountId) throw refuse('invalid_request', 'accountId', 'This is not the id of the account with this reference. Nothing will be erased.');
      await erase(id, { name, by: caller.apiKeyId!, days: eraseAfterDays, endFileLinks });
      return standing(id, reference);
    },
    isClosed: accountId => store.forAccount(accountId, async tx => await tx.getClosure() !== null),
    forOperator: {
      find: id => standing(id, null, true),
      async close(id, { requests }) { await close(id, requests, 'operator'); return standing(id, null); },
      async reopen(id) { await reopen(id, true); return standing(id, null); },
      async erase(id, { name, days, endFileLinks }) { await erase(id, { name, by: 'operator', days, endFileLinks }); return standing(id, null); },
    },
    async work(signal) {
      let more = false;
      for (const { accountId, erase } of await store.system.listClosures(100)) {
        if (signal?.aborted) return false;
        try {
          if (!erase) { more = await settle(accountId, signal) || more; continue; }
          let steps = 0;
          while (steps < TURN.steps && !signal?.aborted && await store.system.eraseStep(accountId)) steps++;
          more ||= steps === TURN.steps;
        } catch (error) { logger.error('account_work_failed', { accountId, error }); }
      }
      return more;
    },
  };
}
