import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { canonical } from '../canonical.js';
import { EsignError, LIMITS, officeUrl } from '../contract/index.js';
import type { Clock, FoundOfficeSession, IdGenerator, LookService, OfficeSessionService, SigningService, SignInMethod, Store, StoredMember, StoredOfficeSession, StoredSignIn } from '../contract/index.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const TOKEN = /^ost_[A-Za-z0-9_-]{43}$/;
/** Using a session is written down at most this often. */
const TOUCH_MS = 60_000;

export function createOfficeSessionService({ store, clock, ids, baseUrl, checkStart, looks, signIn = false }: {
  /** Whether people can sign in to the service itself. Without it their sessions are refused. */
  signIn?: boolean;
  store: Store; clock: Clock; ids: IdGenerator; baseUrl: string; checkStart: SigningService['checkStart']; looks: Pick<LookService, 'dress'>;
}): OfficeSessionService {
  const now = () => clock.now().toISOString();
  const after = (instant: string, ms: number) => new Date(Date.parse(instant) + ms).toISOString();
  const matches = (stored: string | null, expected: string) => {
    if (stored === null || !/^[0-9a-f]{64}$/.test(stored)) return false;
    return timingSafeEqual(Buffer.from(stored), Buffer.from(expected));
  };
  /** What the session depends on, or null when it may not be used. A row that is missing or says too little never reads as "still allowed". */
  const standing = (found: FoundOfficeSession): Standing | null => {
    const { session, key, member } = found;
    if (typeof session.signInId === 'string' && session.apiKeyId === undefined)
      return signInWorks(found.signIn, member, session) ? { session, expiresAt: null, signIn: found.signIn } : null;
    if (typeof session.apiKeyId !== 'string' || session.signInId !== undefined) return null;
    if (key === null || key.revokedAt !== null || (key.expiresAt !== null && !(Date.parse(key.expiresAt) > clock.now().getTime()))) return null;
    return { session, expiresAt: key.expiresAt, signIn: null };
  };
  type Standing = { session: StoredOfficeSession; expiresAt: string | null; signIn: { id: string; createdAt: string; lastUsedAt: string; method: SignInMethod } | null };
  const signInEnds = (signIn: Pick<StoredSignIn, 'createdAt'>) => after(signIn.createdAt, LIMITS.officeMaxHours * 3_600_000);
  /** Asked again at every use: the setting, the person, the role and the sign-in, with its own two limits of time. */
  const signInWorks = <T extends Omit<StoredSignIn, 'tokenHash'>>(found: T | null, member: Pick<StoredMember, 'role' | 'removedAt'> | null, session: Pick<StoredOfficeSession, 'person' | 'role'>): found is T => {
    const instant = clock.now().getTime();
    return signIn && found !== null && found.stage === 'signed_in' && found.endedAt === null && found.memberId === session.person.id &&
      member !== null && member.removedAt === null && member.role === session.role &&
      // A mailbox alone never opens the screens of a manager, whatever happened to the role in the meantime.
      (member.role !== 'manager' || found.method === 'passkey') &&
      Date.parse(signInEnds(found)) > instant && Date.parse(found.lastUsedAt) + LIMITS.signInIdleMinutes * 60_000 > instant;
  };
  const lastMoment = (session: StoredOfficeSession, keyExpiresAt: string | null) => {
    const ends = [after(session.startedAt!, LIMITS.officeMaxHours * 3_600_000)];
    if (keyExpiresAt !== null) ends.push(keyExpiresAt);
    if (session.confirmEveryMinutes) ends.push(after(session.confirmedAt ?? session.startedAt!, session.confirmEveryMinutes * 60_000));
    return new Date(Math.min(...ends.map(end => Date.parse(end)))).toISOString();
  };
  const ends = ({ session, expiresAt, signIn }: Standing) => signIn ? signInEnds(signIn) : lastMoment(session, expiresAt);
  const describe = async (session: StoredOfficeSession, expiresAt: string) => looks.dress(session.accountId, {
    accountName: (await store.forAccount(session.accountId, tx => tx.getAccount())).name,
    person: session.person, role: session.role, expiresAt,
  });

  return {
    async create(caller, { person: { email, ...who }, role, metadata, start: wanted, confirmEveryMinutes }) {
      const person = email ? { ...who, email } : who;
      const { apiKeyId } = caller;
      if (caller.person || apiKeyId === null || !caller.scopes.includes('sessions:create') ||
          (role === 'manager' && !caller.scopes.includes('sessions:create_manager'))) throw new EsignError('insufficient_scope');
      if (wanted && 'documentId' in wanted && !caller.scopes.includes('documents:write')) throw new EsignError('insufficient_scope');
      const code = randomBytes(32).toString('base64url');
      const createdAt = now();
      const codeExpiresAt = after(createdAt, LIMITS.officeCodeSeconds * 1000);
      await store.forAccount(caller.accountId, async tx => {
        const start = wanted && await checkStart(caller, person.id, wanted, tx);
        // A person has one role. Somebody who is no longer a manager must not go on as one in an older page.
        await tx.endOfficeSessionsOf(person.id, createdAt, role);
        await tx.insertOfficeSession({
          id: ids.next('officeSession'), accountId: caller.accountId, apiKeyId,
          ...(caller.keyAccountId === undefined ? {} : { keyAccountId: caller.keyAccountId }), person, role, metadata,
          ...(confirmEveryMinutes ? { confirmEveryMinutes } : {}),
          ...(start ? { start, startKey: 'office-start:' + hash(canonical([person.id, start, metadata])) } : {}),
          codeHash: hash(code), codeExpiresAt, createdAt, tokenHash: null, startedAt: null, lastUsedAt: null, endedAt: null,
        });
      });
      return { url: officeUrl(baseUrl, code), expiresAt: codeExpiresAt };
    },
    endForPerson: (caller, personId) => store.forAccount(caller.accountId, tx => tx.endOfficeSessionsOf(personId, now())),
    confirmForPerson: async (caller, input) => {
      const { apiKeyId } = caller;
      if (apiKeyId === null) throw new EsignError('insufficient_scope');
      return store.forAccount(caller.accountId, tx => tx.confirmOfficeSessionsOf({ ...input, apiKeyId, now: now() }));
    },
    async start(code) {
      const digest = hash(code);
      const found = await store.system.findOfficeSessionByCode(digest);
      const allowed = found && standing(found), session = allowed?.session;
      if (!allowed || !session || !matches(session.codeHash, digest) || session.tokenHash !== null || session.endedAt !== null ||
          Date.parse(session.codeExpiresAt) <= clock.now().getTime()) throw new EsignError('office_session_ended');
      const token = 'ost_' + randomBytes(32).toString('base64url');
      const startedAt = now();
      if (!await store.forAccount(session.accountId, tx => tx.startOfficeSession(session.id, hash(token), startedAt)))
        throw new EsignError('office_session_ended');
      return { token, view: { ...await describe(session, lastMoment({ ...session, startedAt }, allowed.expiresAt)), ...(session.startKey ? { start: true as const } : {}) } };
    },
    async openFor({ accountId, id }) {
      const token = 'ost_' + randomBytes(32).toString('base64url'), instant = now();
      const { session, signIn } = await store.forAccount(accountId, async tx => {
        const signIn = await tx.getSignIn(id), member = signIn && await tx.getMember(signIn.memberId);
        if (!member || !signInWorks(signIn, member, { person: member, role: member.role })) throw new EsignError('office_session_ended');
        // It ends with the sign-in and with the person, which every use of it checks, so nothing has to be locked here.
        const session: StoredOfficeSession = { id: ids.next('officeSession'), accountId, signInId: id, person: { id: member.id, name: member.name, email: member.email }, role: member.role, metadata: {},
          codeHash: hash(randomBytes(32).toString('base64url')), codeExpiresAt: instant, createdAt: instant, tokenHash: hash(token), startedAt: instant, lastUsedAt: instant, endedAt: null };
        await tx.insertOfficeSession(session);
        await tx.touchSignIn(id, instant);
        return { session, signIn };
      });
      return { token, view: await describe(session, signInEnds(signIn)) };
    },
    async authenticate(token) {
      if (!TOKEN.test(token)) return null;
      const digest = hash(token);
      const found = await store.system.findOfficeSessionByToken(digest);
      const allowed = found && standing(found), session = allowed?.session;
      if (!allowed || !session || !matches(session.tokenHash, digest) || session.endedAt !== null) return null;
      const instant = clock.now().getTime();
      const used = Date.parse((allowed.signIn ?? session).lastUsedAt!);
      if (Date.parse(ends(allowed)) <= instant || (!allowed.signIn && used + LIMITS.officeIdleMinutes * 60_000 <= instant)) {
        // It ran out, which is the same as ended. This also erases what the connecting software had filled in.
        await store.forAccount(session.accountId, tx => tx.endOfficeSession(session.id, now()));
        return null;
      }
      if (instant - used >= TOUCH_MS) await store.forAccount(session.accountId, tx => allowed.signIn ? tx.touchSignIn(allowed.signIn.id, now()) : tx.touchOfficeSession(session.id, now()));
      return { accountId: session.accountId, apiKeyId: session.apiKeyId ?? null, ...(allowed.signIn ? { signedInWith: allowed.signIn.method } : {}), scopes: [], sessionId: session.id,
        person: { ...session.person, role: session.role }, metadata: session.metadata, ...(session.startKey ? { startKey: session.startKey } : {}),
        expiresAt: ends(allowed) };
    },
    async view(caller) {
      const { role, ...person } = caller.person;
      return looks.dress(caller.accountId, { accountName: (await store.forAccount(caller.accountId, tx => tx.getAccount())).name, person, role, expiresAt: caller.expiresAt });
    },
    end: caller => store.forAccount(caller.accountId, tx => tx.endOfficeSession(caller.sessionId, now())),
  };
}
