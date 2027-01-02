import { EsignError, LIMITS, MemberInputSchema } from '../contract/index.js';
import type { AccountTx, Clock, IdGenerator, MemberActor, MemberChange, MemberService, Store, StoredMember } from '../contract/index.js';
import { createCodeHashes, newCode } from './codes.js';
import { confirmedLately, signInWorks } from './standing.js';

/** Who may sign in here, and the rules for changing that. Each change is one transaction and holds the lock for the people of the account. */
export function createMemberService({ store, clock, ids, linkKey }: { store: Store; clock: Clock; ids: IdGenerator; linkKey: Uint8Array }): MemberService {
  const now = () => clock.now().toISOString(), hashes = createCodeHashes(linkKey);

  const change = <T>(accountId: string, by: MemberActor, work: (tx: AccountTx, record: (action: MemberChange['action'], member: StoredMember) => Promise<void>) => Promise<T>) =>
    store.forAccount(accountId, async tx => {
      await tx.getAccount();
      await tx.lockMembers();
      if (by.memberId !== null) {
        // Looked up after the lock. Somebody else may have removed this manager while the request was waiting.
        const person = await tx.getMember(by.memberId);
        if (!person || person.removedAt !== null || person.role !== 'manager') throw new EsignError('insufficient_scope');
        const signIn = await tx.getSignIn(by.signInId ?? ''), instant = clock.now().getTime();
        if (!signInWorks(signIn, person, instant) || signIn.memberId !== person.id) throw new EsignError('office_session_ended');
        if (!confirmedLately(signIn, instant)) throw new EsignError('confirmation_required');
      }
      const acting = by.memberId === null ? null : await tx.getMember(by.memberId);
      return work(tx, (action, { id, name, email, role }) => tx.recordMemberChange({
        id: ids.next('memberChange'), accountId, occurredAt: now(), action, member: { id, name, email, role },
        by: acting && { id: acting.id, name: acting.name, email: acting.email }, ip: by.ip, userAgent: by.userAgent,
      }));
    });
  const active = async (tx: AccountTx, memberId: string) => {
    const member = await tx.getMember(memberId);
    if (!member || member.removedAt !== null) throw new EsignError('not_found');
    return member;
  };
  /** Everything that is open ends in the same transaction, so nobody goes on in a role they lost. */
  const signOut = async (tx: AccountTx, memberId: string) => {
    await tx.endSignInCodes(memberId, now());
    await tx.endSignIns(memberId, now());
    await tx.endOfficeSessionsOf(memberId, now());
  };
  /** An account that has a manager with a working device never loses the last one this way. Without any, nobody here could add people or give out a new device. */
  const keepOne = async (tx: AccountTx, member: StoredMember) => {
    if (member.role !== 'manager') return;
    const withDevice = new Set((await tx.listPasskeys()).map(passkey => passkey.memberId));
    if (withDevice.has(member.id) && !(await tx.listMembers()).some(other => other.id !== member.id && other.role === 'manager' && withDevice.has(other.id)))
      throw new EsignError('last_manager');
  };
  const newSetup = (memberId: string) => {
    const code = newCode();
    return { code, setup: { codeHash: hashes.setup(memberId, code), expiresAt: new Date(clock.now().getTime() + LIMITS.setupCodeHours * 3_600_000).toISOString(), triesLeft: LIMITS.setupCodeTries } };
  };

  return {
    list: accountId => store.forAccount(accountId, async tx => {
      await tx.getAccount();
      const devices = await tx.listPasskeys();
      return (await tx.listMembers()).map(({ id, name, email, role, addedAt }) => ({ id, name, email, role, addedAt, devices: devices.filter(({ memberId }) => memberId === id).length }));
    }),
    add: (accountId, input, by) => change(accountId, by, async (tx, record) => {
      const { name, email, role } = MemberInputSchema.parse(input), members = await tx.listMembers();
      if (members.some(member => member.email === email)) throw new EsignError('member_exists');
      if (members.length >= LIMITS.members) throw new EsignError('member_limit');
      // Always a new id. A successor, or the same person years later, does not see the documents of whoever had this address before.
      const id = ids.next('member'), made = role === 'manager' ? newSetup(id) : null;
      const member: StoredMember = { id, accountId, name, email, role, addedAt: now(), removedAt: null, setup: made?.setup ?? null };
      await tx.insertMember(member);
      await record('added', member);
      return { memberId: id, setupCode: made?.code ?? null };
    }),
    remove: (accountId, memberId, by) => change(accountId, by, async (tx, record) => {
      const member = await active(tx, memberId);
      await keepOne(tx, member);
      await signOut(tx, memberId);
      await tx.removePasskeys(memberId, now());
      await tx.updateMember({ ...member, removedAt: now(), setup: null });
      await record('removed', member);
    }),
    changeRole: (accountId, memberId, role, by) => change(accountId, by, async (tx, record) => {
      const member = await active(tx, memberId);
      if (member.role === role) return { setupCode: null };
      await keepOne(tx, member);
      await signOut(tx, memberId);
      await tx.removePasskeys(memberId, now());
      const made = role === 'manager' ? newSetup(memberId) : null, changed = { ...member, role, setup: made?.setup ?? null };
      await tx.updateMember(changed);
      await record('role_changed', changed);
      return { setupCode: made?.code ?? null };
    }),
    // The way back after a lost device, so it also works for the last manager.
    newDevice: (accountId, memberId, by) => change(accountId, by, async (tx, record) => {
      const member = await active(tx, memberId);
      if (member.role !== 'manager') throw new EsignError('invalid_state');
      await signOut(tx, memberId);
      await tx.removePasskeys(memberId, now());
      const { code, setup } = newSetup(memberId);
      await tx.updateMember({ ...member, setup });
      await record('new_device', member);
      return { setupCode: code };
    }),
  };
}
