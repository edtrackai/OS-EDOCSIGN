import { LIMITS, type StoredMember, type StoredSignIn } from '../contract/index.js';

type SignIn = Omit<StoredSignIn, 'tokenHash'>;
type Standing = Pick<StoredMember, 'role' | 'removedAt'> | null;
export const signInEnds = (signIn: Pick<StoredSignIn, 'createdAt'>) => new Date(Date.parse(signIn.createdAt) + LIMITS.officeMaxHours * 3_600_000).toISOString();

const open = (found: SignIn, member: Standing) => found.endedAt === null && member !== null && member.removedAt === null;
/** Asked again at every use: the person, the role and the sign-in, with its two limits of time. */
export const signInWorks = <T extends SignIn>(found: T | null, member: Standing, instant: number): found is T =>
  found !== null && found.stage === 'signed_in' && open(found, member) &&
  // A mailbox alone never opens the screens of a manager, whatever happened to the role in the meantime.
  (member!.role !== 'manager' || found.method === 'passkey') &&
  Date.parse(signInEnds(found)) > instant && Date.parse(found.lastUsedAt) + LIMITS.signInIdleMinutes * 60_000 > instant;
/** For changes of people and devices. A cookie that was taken, or a computer that was left open, is not enough for them. */
export const confirmedLately = (found: Pick<StoredSignIn, 'confirmedAt'>, instant: number) => found.confirmedAt !== null && Date.parse(found.confirmedAt) + LIMITS.confirmedMinutes * 60_000 > instant;
/** A manager between the code from the email and the first device. */
export const setUpWorks = <T extends SignIn>(found: T | null, member: Standing, instant: number): found is T =>
  found !== null && found.stage === 'set_up' && open(found, member) && member!.role === 'manager' && Date.parse(found.createdAt) + LIMITS.signInSetUpMinutes * 60_000 > instant;
