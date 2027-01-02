import { randomBytes } from 'node:crypto';
import { EsignError, LIMITS, MemberInputSchema } from '../contract/index.js';
import type { AccountTx, Clock, EmailMessage, IdGenerator, Logger, Mailer, SignInMethod, SignInService, Store, StoredMember, StoredSignIn, StoredSignInCode, UsedCredential, Whereabouts } from '../contract/index.js';
import { mailDiagnostic } from '../mail/index.js';
import { createCodeHashes, newCode, readCode, sameHash, sha256, showCode } from './codes.js';
import { changeEmail, codeEmail, deviceEmail, noticeEmail } from './emails.js';
import { createChallenges, readMade, readUsed } from './passkeys.js';
import { confirmedLately, setUpWorks, signInWorks } from './standing.js';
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
  const time = () => clock.now().getTime(), now = () => clock.now().toISOString(), hashes = createCodeHashes(linkKey), challenges = createChallenges(linkKey), rpId = new URL(baseUrl).hostname;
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
      // One try only, and whoever waits for the code asks again. It counts unless the mail server certainly did not take it. Otherwise a server
      // that takes every email and then breaks the connection would send as many as a stranger asks for.
      const problem = mailDiagnostic(error);
      logger.warn('sign_in_email_not_accepted', { accountId, error: problem });
      await record(problem.notTaken ? 'refused' : 'accepted');
      return;
    }
    await record('accepted');
  };
  const quietly = async (work: () => Promise<void>) => {
    try { await work(); } catch (error) { logger.error('sign_in_email_failed', { error }); }
  };

  const begin = async (tx: AccountTx, member: StoredMember, stage: StoredSignIn['stage'], method: SignInMethod) => {
    const token = 'sit_' + randomBytes(32).toString('base64url');
    const signIn: StoredSignIn = { id: ids.next('signIn'), accountId: member.accountId, memberId: member.id, stage, method, tokenHash: sha256(token), createdAt: now(), lastUsedAt: now(), confirmedAt: method === 'passkey' ? now() : null, endedAt: null };
    await tx.insertSignIn(signIn);
    return { token, accountId: signIn.accountId, id: signIn.id, stage };
  };
  /** Each challenge is good for one answer, also when two come at the same moment or to two servers. */
  const useUp = (challenge: string) => store.system.hitRateLimit('passkey-challenge:' + sha256(challenge), 1, 3600, now());
  const person = async (tx: AccountTx, { id }: Whereabouts) => { const signIn = await tx.getSignIn(id); return { signIn, member: signIn && await tx.getMember(signIn.memberId) }; };
  /**
   * Who may add a device: with the code from an email and the setup code the first one, and somebody who just confirmed with a device a further one.
   * A wrong setup code is counted, so the caller has to throw after the transaction. Otherwise the count would be lost with it.
   */
  const mayAdd = async (tx: AccountTx, at: Whereabouts, setupCode: string | undefined) => {
    await tx.lockMembers();
    const { signIn, member } = await person(tx, at), refused = (code: 'office_session_ended' | 'insufficient_scope' | 'setup_refused' | 'confirmation_required') => ({ refused: new EsignError(code) });
    if (signInWorks(signIn, member, time())) {
      if (member!.role !== 'manager') return refused('insufficient_scope');
      if (!confirmedLately(signIn, time())) return refused('confirmation_required');
      return { signIn, member: member! };
    }
    if (!setUpWorks(signIn, member, time())) return refused('office_session_ended');
    const { setup } = member!, code = readCode(setupCode ?? '');
    if (code === null || !setup || setup.triesLeft < 1 || Date.parse(setup.expiresAt) <= time()) return refused('setup_refused');
    if (!sameHash(setup.codeHash, hashes.setup(member!.id, code))) {
      await tx.updateMember({ ...member!, setup: { ...setup, triesLeft: setup.triesLeft - 1 } });
      return refused('setup_refused');
    }
    return { signIn, member: member! };
  };
  const addPurpose = ({ id }: Whereabouts) => 'add ' + id, confirmPurpose = ({ id }: Whereabouts) => 'confirm ' + id, enterPurpose = (browser: string) => 'enter ' + sha256(browser);
  /** The device that gave this answer, or null. Whether it was taken away is asked by the caller, under the lock. It is checked in full before the challenge counts as used. */
  const answered = async (credential: UsedCredential, purpose: string) => {
    const found = await store.system.findPasskey(credential.id);
    if (!found) return null;
    const passkey = await store.forAccount(found.accountId, tx => tx.getPasskey(found.id));
    if (!passkey || passkey.credentialId !== credential.id) return null;
    const answer = readUsed(credential, baseUrl, passkey.publicKey);
    if (!answer || !challenges.fits(answer.challenge, purpose, time()) ||
        (credential.userHandle !== null && Buffer.from(credential.userHandle, 'base64url').toString() !== passkey.memberId) || !await useUp(answer.challenge)) return null;
    return passkey;
  };
  /** One try for each, like the codes. The permanent record of people has it in any case. */
  const tell = (accountId: string, messages: EmailMessage[]) => Promise.all(messages.map(message => emails.add(null, () => quietly(() => deliver(accountId, message, null))) ?? full())).then(() => {});

  /**
   * Gives this browser a new sign-in and ends the one it had, in the same transaction. In another company that is not possible, so the old one ends second:
   * when that fails, the new token was not given to anybody yet.
   */
  const instead = async <T extends Whereabouts>(before: string | undefined, accountId: string, work: (tx: AccountTx) => Promise<T>) => {
    const old = before ? await find(before) : null;
    const made = await store.forAccount(accountId, async tx => { const result = await work(tx); if (old?.accountId === accountId) await tx.endSignIn(old.id, now()); return result; });
    if (old && old.accountId !== accountId) await store.forAccount(old.accountId, tx => tx.endSignIn(old.id, now()));
    return made;
  };

  const find = async (token: string) => TOKEN.test(token) ? store.system.findSignIn(sha256(token)) : null;

  return {
    find,
    needsDevice: at => store.forAccount(at.accountId, async tx => { const { signIn, member } = await person(tx, at); return setUpWorks(signIn, member, time()); }),
    async startDevice(at, setupCode) {
      const result = await store.forAccount(at.accountId, async tx => {
        const allowed = await mayAdd(tx, at, setupCode);
        return 'refused' in allowed ? allowed : { member: allowed.member, company: (await tx.getAccount()).name, devices: await tx.listPasskeys(allowed.member.id) };
      });
      if ('refused' in result) throw result.refused;
      const { member, company, devices } = result;
      if (devices.length >= LIMITS.devices) throw new EsignError('device_limit');
      // The device shows this name when somebody has to choose, and one address can sign in to more than one company.
      return { challenge: challenges.make(addPurpose(at), time()), rp: { id: rpId, name: company }, user: { id: Buffer.from(member.id).toString('base64url'), name: `${member.email} (${company})`, displayName: member.name }, existing: devices.map(device => device.credentialId) };
    },
    async saveDevice(at, credential, setupCode, origin) {
      const answer = readMade(credential, baseUrl);
      if (!answer || !challenges.fits(answer.challenge, addPurpose(at), time())) throw new EsignError('device_refused');
      // Before the transaction, because these take a connection of their own. Many at once would otherwise wait for each other for ever.
      if (await store.system.findPasskey(credential.id) || !await useUp(answer.challenge)) throw new EsignError('device_refused');
      const result = await store.forAccount(at.accountId, async tx => {
        const allowed = await mayAdd(tx, at, setupCode);
        if ('refused' in allowed) return allowed;
        const { member } = allowed;
        if ((await tx.listPasskeys(member.id)).length >= LIMITS.devices) return { refused: new EsignError('device_limit') };
        await tx.insertPasskey({ id: ids.next('passkey'), accountId: at.accountId, memberId: member.id, credentialId: credential.id, publicKey: credential.publicKey, createdAt: now(), removedAt: null });
        await tx.updateMember({ ...member, setup: null });
        await tx.endSignInCodes(member.id, now());
        const by = { id: member.id, name: member.name, email: member.email };
        await tx.recordMemberChange({ id: ids.next('memberChange'), accountId: at.accountId, occurredAt: now(), action: 'device_set_up', member: { ...by, role: member.role }, by, ...origin });
        const company = (await tx.getAccount()).name, managers = (await tx.listMembers()).filter(({ role }) => role === 'manager');
        const messages = managers.map(to => deviceEmail({ messageId: 'device-set-up.' + ids.next('event'), member: to, company, baseUrl, about: member.name }));
        // A further device changes nothing for whoever is signed in and perhaps in the middle of something.
        if (allowed.signIn.stage === 'signed_in') return { token: null, messages };
        // The first one signs in, with a new cookie. Whoever else has the code from the same email gets no further.
        await tx.endSignIns(member.id, now());
        return { token: (await begin(tx, member, 'signed_in', 'passkey')).token, messages };
      }).catch(error => { throw (error as { code?: unknown }).code === '23505' ? new EsignError('device_refused') : error; });
      if ('refused' in result) throw result.refused;
      return { token: result.token, told: tell(at.accountId, result.messages) };
    },
    async tellManagers(accountId, what, memberId, by) {
      await quietly(async () => tell(accountId, await store.forAccount(accountId, async tx => {
        const about = await tx.getMember(memberId), company = (await tx.getAccount()).name;
        return about ? (await tx.listMembers()).filter(({ role }) => role === 'manager').map(to => changeEmail({ messageId: 'managers.' + ids.next('event'), member: to, company, baseUrl, about, what, by })) : [];
      })));
    },
    startWithDevice: browser => ({ challenge: challenges.make(enterPurpose(browser), time()), rpId }),
    async enterWithDevice(browser, credential, before) {
      const refused = new EsignError('device_refused'), passkey = await answered(credential, enterPurpose(browser));
      if (!passkey) throw refused;
      return instead(before, passkey.accountId, async tx => {
        // Again under the lock: the person or the device may have been removed in the meantime.
        await tx.lockMembers();
        const member = await tx.getMember(passkey.memberId);
        if (!member || member.removedAt !== null || member.role !== 'manager' || !(await tx.listPasskeys(member.id)).some(({ id }) => id === passkey.id)) throw refused;
        return begin(tx, member, 'signed_in', 'passkey');
      });
    },
    async startConfirmation(at) {
      const credentials = await store.forAccount(at.accountId, async tx => {
        const { signIn, member } = await person(tx, at);
        return signInWorks(signIn, member, time()) ? (await tx.listPasskeys(signIn.memberId)).map(device => device.credentialId) : null;
      });
      if (!credentials) throw new EsignError('office_session_ended');
      return { challenge: challenges.make(confirmPurpose(at), time()), rpId, credentials };
    },
    async confirm(at, credential) {
      const passkey = await answered(credential, confirmPurpose(at));
      if (!passkey) throw new EsignError('device_refused');
      await store.forAccount(at.accountId, async tx => {
        await tx.lockMembers();
        const { signIn, member } = await person(tx, at);
        if (!signInWorks(signIn, member, time())) throw new EsignError('office_session_ended');
        // The device has to be one of the person who is signed in, and not of a colleague who sits next to them, or of the same person in another company.
        if (!(await tx.listPasskeys(signIn.memberId)).some(({ id }) => id === passkey.id)) throw new EsignError('device_refused');
        await tx.confirmSignIn(at.id, now());
      });
    },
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

    async enter(typedEmail, typedCode, before) {
      const refused = new EsignError('sign_in_refused');
      const parsed = MemberInputSchema.shape.email.safeParse(typedEmail), code = readCode(typedCode);
      if (!parsed.success || code === null) throw refused;
      // Address and code are looked for together, so a wrong code and an unknown address are the same one search.
      const codeHash = hashes.email(parsed.data, code), found = await store.system.findSignInCode(codeHash);
      if (!found) throw refused;
      return instead(before, found.accountId, async tx => {
        await tx.lockMembers();
        const stored = await tx.getSignInCode(found.id), member = stored && await tx.getMember(stored.memberId);
        if (!stored || !sameHash(stored.codeHash, codeHash) || stored.endedAt !== null || !(age(stored.createdAt) < LIMITS.signInCodeMinutes * MINUTE) ||
            !member || member.removedAt !== null || member.email !== parsed.data || await signsInWithDevice(tx, member)) throw refused;
        // This one and all others of this person in this company. The count begins again with them.
        await tx.endSignInCodes(member.id, now());
        return begin(tx, member, member.role === 'manager' ? 'set_up' : 'signed_in', 'email_code');
      });
    },
  };
}
