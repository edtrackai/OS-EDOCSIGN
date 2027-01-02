import { expect, test } from 'vitest';
import { realIds } from '../../lifecycle/index.js';
import type { MemberTx, StoredMember } from '../../contract/index.js';
import { database, databaseUrl } from './database.js';

const at = '2027-01-02T12:00:00.000Z', later = '2027-01-02T13:00:00.000Z';

test.skipIf(!databaseUrl)('one company never reaches people, codes, sign-ins, devices or changes of another', async () => {
  const db = await database();
  try {
    const member = (accountId: string, extra: Partial<StoredMember> = {}): StoredMember =>
      ({ id: realIds.next('member'), accountId, name: 'Ada', email: 'ada@example.com', role: 'manager', addedAt: at, removedAt: null, setup: null, ...extra });
    const fill = async (accountId: string) => {
      const person = member(accountId), of = { accountId, memberId: person.id, createdAt: at };
      await db.store.system.insertAccount({ id: accountId, name: accountId, createdAt: at });
      const ids = { code: realIds.next('signInCode'), signIn: realIds.next('signIn'), passkey: realIds.next('passkey') };
      await db.store.forAccount(accountId, async tx => {
        await tx.insertMember(person);
        await tx.insertSignInCode({ ...of, id: ids.code, codeHash: accountId + 'c', delivery: 'sending', endedAt: null });
        await tx.insertSignIn({ ...of, id: ids.signIn, stage: 'signed_in', method: 'passkey', tokenHash: accountId + 't', lastUsedAt: at, confirmedAt: null, endedAt: null });
        await tx.insertPasskey({ ...of, id: ids.passkey, credentialId: accountId + 'k', publicKey: 'x', removedAt: null });
        await tx.recordMemberChange({ id: realIds.next('memberChange'), accountId, occurredAt: at, action: 'added', member: person, by: null, ip: null, userAgent: null });
      });
      return { person, ids };
    };
    const a = realIds.next('account'), b = realIds.next('account'), mine = await fill(a), theirs = await fill(b);
    const everything = async (tx: MemberTx, of = theirs) => [await tx.getMember(of.person.id), await tx.listSignInCodes(of.person.id), await tx.getSignIn(of.ids.signIn), await tx.listPasskeys(of.person.id)];
    await db.store.forAccount(a, async tx => {
      expect(await everything(tx)).toEqual([null, [], null, []]);
      expect([await tx.listMembers(), (await tx.listPasskeys()).length, (await tx.listMemberChanges()).map(change => change.member.id)]).toEqual([[mine.person], 1, [mine.person.id]]);
      expect([await tx.endSignIns(theirs.person.id, later), await tx.endSignIn(theirs.ids.signIn, later), await tx.endSignInCodes(theirs.person.id, later), await tx.removePasskeys(theirs.person.id, later)]).toEqual([0, false, 0, 0]);
      await expect(tx.updateMember({ ...theirs.person, accountId: a })).rejects.toThrow('Record not found');
      await expect(tx.updateMember(theirs.person)).rejects.toThrow('Account mismatch');
    });
    expect((await db.store.forAccount(b, tx => everything(tx))).flat().filter(Boolean)).toHaveLength(4);
    // What is ended counts no more, and ending it again changes nothing.
    await db.store.forAccount(a, async tx => {
      expect([await tx.endSignIns(mine.person.id, later), await tx.endSignInCodes(mine.person.id, later), await tx.removePasskeys(mine.person.id, later), await tx.endSignIn(mine.ids.signIn, later)]).toEqual([1, 1, 1, false]);
      await tx.touchSignIn(mine.ids.signIn, later);
      expect(await everything(tx, mine)).toEqual([mine.person, [], expect.objectContaining({ lastUsedAt: at, endedAt: later }), []]);
    });
    // One person for each address and company, unless the earlier one was removed. A new one is somebody else.
    await expect(db.store.forAccount(a, tx => tx.insertMember(member(a)))).rejects.toThrow();
    const again = member(a);
    await db.store.forAccount(a, async tx => { await tx.updateMember({ ...mine.person, removedAt: later }); await tx.insertMember(again); });
    expect((await db.store.system.findMembers('ada@example.com')).map(found => found.id).sort()).toEqual([again.id, theirs.person.id].sort());
  } finally { await db.close(); }
}, 30_000);
