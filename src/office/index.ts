import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { canonical } from '../canonical.js';
import { EsignError, LIMITS, officeUrl } from '../contract/index.js';
import type { Clock, FoundOfficeSession, IdGenerator, KeyOfficeSession, LookService, OfficeSessionService, SigningService, Store, StoredOfficeSession } from '../contract/index.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const TOKEN = /^ost_[A-Za-z0-9_-]{43}$/;
/** Using a session is written down at most this often. */
const TOUCH_MS = 60_000;

export function createOfficeSessionService({ store, clock, ids, baseUrl, checkStart, looks }: {
  store: Store; clock: Clock; ids: IdGenerator; baseUrl: string; checkStart: SigningService['checkStart']; looks: Pick<LookService, 'dress'>;
}): OfficeSessionService {
  const now = () => clock.now().toISOString();
  const after = (instant: string, ms: number) => new Date(Date.parse(instant) + ms).toISOString();
  const matches = (stored: string | null, expected: string) => {
    if (stored === null || !/^[0-9a-f]{64}$/.test(stored)) return false;
    return timingSafeEqual(Buffer.from(stored), Buffer.from(expected));
  };
  /** What the session depends on, or null when it may not be used. A row that is missing or says too little never reads as "still allowed". */
  const standing = ({ session, key }: FoundOfficeSession): { session: KeyOfficeSession; expiresAt: string | null } | null => {
    if (typeof session.apiKeyId !== 'string' || session.signInId !== undefined) return null;
    if (key === null || key.revokedAt !== null || (key.expiresAt !== null && !(Date.parse(key.expiresAt) > clock.now().getTime()))) return null;
    return { session, expiresAt: key.expiresAt };
  };
  const lastMoment = (session: StoredOfficeSession, keyExpiresAt: string | null) => {
    const ends = [after(session.startedAt!, LIMITS.officeMaxHours * 3_600_000)];
    if (keyExpiresAt !== null) ends.push(keyExpiresAt);
    if (session.confirmEveryMinutes) ends.push(after(session.confirmedAt ?? session.startedAt!, session.confirmEveryMinutes * 60_000));
    return new Date(Math.min(...ends.map(end => Date.parse(end)))).toISOString();
  };
  const describe = async (session: StoredOfficeSession, expiresAt: string) => looks.dress(session.accountId, {
    accountName: (await store.forAccount(session.accountId, tx => tx.getAccount())).name,
    person: session.person, role: session.role, expiresAt,
  });

  return {
    async create(caller, { person: { email, ...who }, role, metadata, start: wanted, confirmEveryMinutes }) {
      const person = email ? { ...who, email } : who;
      if (caller.person || !caller.scopes.includes('sessions:create') ||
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
          id: ids.next('officeSession'), accountId: caller.accountId, apiKeyId: caller.apiKeyId,
          ...(caller.keyAccountId === undefined ? {} : { keyAccountId: caller.keyAccountId }), person, role, metadata,
          ...(confirmEveryMinutes ? { confirmEveryMinutes } : {}),
          ...(start ? { start, startKey: 'office-start:' + hash(canonical([person.id, start, metadata])) } : {}),
          codeHash: hash(code), codeExpiresAt, createdAt, tokenHash: null, startedAt: null, lastUsedAt: null, endedAt: null,
        });
      });
      return { url: officeUrl(baseUrl, code), expiresAt: codeExpiresAt };
    },
    endForPerson: (caller, personId) => store.forAccount(caller.accountId, tx => tx.endOfficeSessionsOf(personId, now())),
    confirmForPerson: (caller, input) => store.forAccount(caller.accountId, tx => tx.confirmOfficeSessionsOf({ ...input, apiKeyId: caller.apiKeyId, now: now() })),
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
    async authenticate(token) {
      if (!TOKEN.test(token)) return null;
      const digest = hash(token);
      const found = await store.system.findOfficeSessionByToken(digest);
      const allowed = found && standing(found), session = allowed?.session;
      if (!allowed || !session || !matches(session.tokenHash, digest) || session.endedAt !== null) return null;
      const instant = clock.now().getTime();
      const used = Date.parse(session.lastUsedAt!);
      if (Date.parse(lastMoment(session, allowed.expiresAt)) <= instant || used + LIMITS.officeIdleMinutes * 60_000 <= instant) {
        // It ran out, which is the same as ended. This also erases what the connecting software had filled in.
        await store.forAccount(session.accountId, tx => tx.endOfficeSession(session.id, now()));
        return null;
      }
      if (instant - used >= TOUCH_MS) await store.forAccount(session.accountId, tx => tx.touchOfficeSession(session.id, now()));
      return { accountId: session.accountId, apiKeyId: session.apiKeyId, scopes: [], sessionId: session.id,
        person: { ...session.person, role: session.role }, metadata: session.metadata, ...(session.startKey ? { startKey: session.startKey } : {}),
        expiresAt: lastMoment(session, allowed.expiresAt) };
    },
    async view(caller) {
      const { role, ...person } = caller.person;
      return looks.dress(caller.accountId, { accountName: (await store.forAccount(caller.accountId, tx => tx.getAccount())).name, person, role, expiresAt: caller.expiresAt });
    },
    end: caller => store.forAccount(caller.accountId, tx => tx.endOfficeSession(caller.sessionId, now())),
  };
}
