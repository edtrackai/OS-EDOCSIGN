import { randomBytes } from 'node:crypto';
import { EsignError, LIMITS, MemberInputSchema } from '../contract/index.js';
import type { AccountTx, Clock, EmailMessage, IdGenerator, Logger, Mailer, SignInService, Store, StoredMember, StoredSignIn, StoredSignInCode } from '../contract/index.js';
import { mailDiagnostic } from '../mail/index.js';
import { createCodeHashes, newCode, readCode, sameHash, sha256, showCode } from './codes.js';
import { codeEmail, noticeEmail } from './emails.js';
import { boundedQueue } from './queue.js';

const MINUTE = 60_000;
const TOKEN = /^sit_[A-Za-z0-9_-]{43}$/;
/** So many addresses can wait, and so many emails can be on their way. Whoever comes when it is full gets the same answer and no email. */
export const SIGN_IN_QUEUES = { addresses: 1000, lookups: 2, emails: 500, sending: 5 } as const;
/** Shorter than `signInCodeSendingMinutes`, so that an email on its way always counts. */
const SEND_MS = 100_000;

export function createSignInService({ store, clock, ids, logger, mailer, linkKey, baseUrl, queues = SIGN_IN_QUEUES }: {
  store: Store; clock: Clock; ids: IdGenerator; logger: Logger; mailer: Mailer; linkKey: Uint8Array; baseUrl: string;
  queues?: { addresses: number; lookups: number; emails: number; sending: number };
}): SignInService {
  const time = () => clock.now().getTime(), now = () => clock.now().toISOString(), hashes = createCodeHashes(linkKey);
  const age = (instant: string) => time() - Date.parse(instant);
  const lookups = boundedQueue(queues.lookups, queues.addresses), emails = boundedQueue(queues.sending, queues.emails);
  const full = () => logger.warn('sign_in_queue_full');

  const counts = (code: StoredSignInCode) => code.delivery === 'refused' ? false
    : age(code.createdAt) < (code.delivery === 'sending' ? LIMITS.signInCodeSendingMinutes : LIMITS.signInCodeCountsMinutes) * MINUTE;
  const signsInWithDevice = async (tx: AccountTx, member: StoredMember) => member.role === 'manager' && (await tx.listPasskeys(member.id)).length > 0;

  /** Decides under the lock, so that two requests at once cannot both take the last place. Null when nothing is sent. */
  const prepare = (accountId: string, memberId: string) => store.forAccount(accountId, async tx => {
    await tx.lockMembers();
    const member = await tx.getMember(memberId);
    if (!member || member.removedAt !== null) return null;
    const company = (await tx.getAccount()).name;
    if (await signsInWithDevice(tx, member)) {
      if (member.noticeAt !== undefined && age(member.noticeAt) < 24 * 60 * MINUTE) return null;
      await tx.updateMember({ ...member, noticeAt: now() });
      return { message: noticeEmail({ messageId: 'sign-in-notice.' + ids.next('signInCode'), member, company, baseUrl }), codeId: null };
    }
    if ((await tx.listSignInCodes(memberId)).filter(counts).length >= LIMITS.signInCodes) return null;
    const code = newCode(), codeId = ids.next('signInCode');
    await tx.insertSignInCode({ id: codeId, accountId, memberId, codeHash: hashes.email(member.email, code), createdAt: now(), delivery: 'sending', endedAt: null });
    return { message: codeEmail({ messageId: codeId, member, company, baseUrl, code: showCode(code) }), codeId };
  });
  const deliver = async (accountId: string, message: EmailMessage, codeId: string | null) => {
    const record = async (delivery: StoredSignInCode['delivery']) => { if (codeId) await store.forAccount(accountId, tx => tx.recordSignInDelivery(codeId, delivery)); };
    try { await mailer.send(message, AbortSignal.timeout(SEND_MS)); }
    catch (error) {
      // One try only. Whoever waits for the code asks again, and this one does not count.
      logger.warn('sign_in_email_not_accepted', { accountId, error: mailDiagnostic(error) });
      await record('refused');
      return;
    }
    await record('accepted');
  };
  const quietly = async (work: () => Promise<void>) => {
    try { await work(); } catch (error) { logger.error('sign_in_email_failed', { error }); }
  };

  const find = async (token: string) => TOKEN.test(token) ? store.system.findSignIn(sha256(token)) : null;

  return {
    find,
    async leave(token) {
      const found = await find(token);
      if (found) await store.forAccount(found.accountId, tx => tx.endSignIn(found.id, now()));
    },
    async ask(typed) {
      const { email } = MemberInputSchema.pick({ email: true }).parse({ email: typed }), sending: Promise<void>[] = [];
      // The same address is not looked up twice while it waits.
      const taken = lookups.add(email, () => quietly(async () => {
        for (const { accountId, id } of await store.system.findMembers(email)) await quietly(async () => {
          // A place is taken before the code is made. Otherwise a code that nobody ever gets would count.
          const sent = emails.add(id, () => quietly(async () => {
            const prepared = await prepare(accountId, id);
            if (prepared) await deliver(accountId, prepared.message, prepared.codeId);
          }));
          if (sent) sending.push(sent); else full();
        });
      }));
      if (!taken) return full();
      await taken;
      await Promise.all(sending);
    },

    async enter(typedEmail, typedCode) {
      const refused = new EsignError('sign_in_refused');
      const parsed = MemberInputSchema.shape.email.safeParse(typedEmail), code = readCode(typedCode);
      if (!parsed.success || code === null) throw refused;
      // Address and code are looked for together, so a wrong code and an unknown address are the same one search.
      const codeHash = hashes.email(parsed.data, code), found = await store.system.findSignInCode(codeHash);
      if (!found) throw refused;
      return store.forAccount(found.accountId, async tx => {
        await tx.lockMembers();
        const stored = await tx.getSignInCode(found.id), member = stored && await tx.getMember(stored.memberId);
        if (!stored || !sameHash(stored.codeHash, codeHash) || stored.endedAt !== null || !(age(stored.createdAt) < LIMITS.signInCodeMinutes * MINUTE) ||
            !member || member.removedAt !== null || member.email !== parsed.data || await signsInWithDevice(tx, member)) throw refused;
        // This one and all others of this person in this company. The count begins again with them.
        await tx.endSignInCodes(member.id, now());
        const token = 'sit_' + randomBytes(32).toString('base64url');
        const signIn: StoredSignIn = { id: ids.next('signIn'), accountId: found.accountId, memberId: member.id, stage: member.role === 'manager' ? 'set_up' : 'signed_in', method: 'email_code',
          tokenHash: sha256(token), createdAt: now(), lastUsedAt: now(), confirmedAt: null, endedAt: null };
        await tx.insertSignIn(signIn);
        return { token, accountId: signIn.accountId, id: signIn.id, stage: signIn.stage };
      });
    },
  };
}
