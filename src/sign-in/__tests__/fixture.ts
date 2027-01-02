import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { realIds } from '../../lifecycle/index.js';
import type { MemberActor, SignInMethod, Store, StoredSignIn } from '../../contract/index.js';
import { database } from '../../store/__tests__/database.js';
import { createMemberService } from '../members.js';

export const server = { memberId: null, ip: null, userAgent: null };
export const START = Date.parse('2027-01-04T09:00:00.000Z');

/** People in a real database, and a clock that the test moves. */
export async function memberFixture() {
  const db = await database(), linkKey = randomBytes(32), admin = new pg.Client({ connectionString: db.adminUrl });
  await admin.connect();
  let time = START;
  const clock = { now: () => new Date(time) }, members = createMemberService({ store: db.store, clock, ids: realIds, linkKey });
  const account = async (name = 'Example Ltd') => { const id = realIds.next('account'); await db.store.system.insertAccount({ id, name, createdAt: clock.now().toISOString() }); return id; };
  /** Somebody who signed in with a device just now and acts in the office. */
  const as = async (accountId: string, memberId: string, extra: Partial<StoredSignIn> = {}): Promise<MemberActor> => {
    const now = clock.now().toISOString(), { id } = await giveSignIn(db.store, accountId, memberId, 'passkey', { createdAt: now, lastUsedAt: now, confirmedAt: now, ...extra });
    return { memberId, signInId: id, ip: '192.0.2.1', userAgent: 'Browser' };
  };
  return { db, admin, clock, members, linkKey, account, as, advance: (ms: number) => { time += ms; }, close: async () => { await admin.end(); await db.close(); } };
}
export const giveDevice = (store: Store, accountId: string, memberId: string) => store.forAccount(accountId, tx =>
  tx.insertPasskey({ id: realIds.next('passkey'), accountId, memberId, credentialId: randomBytes(16).toString('base64url'), publicKey: '', createdAt: new Date().toISOString(), removedAt: null }));
export const giveSignIn = async (store: Store, accountId: string, memberId: string, method: SignInMethod = 'email_code', extra: Partial<StoredSignIn> = {}) => {
  const id = realIds.next('signIn'), now = new Date().toISOString();
  await store.forAccount(accountId, tx => tx.insertSignIn({ id, accountId, memberId, stage: 'signed_in', method, tokenHash: randomBytes(32).toString('hex'), createdAt: now, lastUsedAt: now, confirmedAt: null, endedAt: null, ...extra }));
  return { accountId, id };
};
