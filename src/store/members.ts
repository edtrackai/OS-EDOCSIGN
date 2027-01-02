import type pg from 'pg';
import type { MemberChange, MemberTx, StoredMember, StoredPasskey, StoredSignIn, StoredSignInCode } from '../contract/index.js';

/** The tables for people who sign in to the service itself. `member_changes` is their permanent record. */
export const MEMBER_TABLES = ['members', 'sign_in_codes', 'sign_ins', 'passkeys', 'member_changes'] as const;

/** They can be made again on a database that has them already. Row security and rights come with those of the other tables. */
export const memberTables = `
  CREATE TABLE IF NOT EXISTS esign.members (LIKE esign.accounts INCLUDING ALL);
  CREATE TABLE IF NOT EXISTS esign.sign_in_codes (LIKE esign.accounts INCLUDING ALL);
  CREATE TABLE IF NOT EXISTS esign.sign_ins (LIKE esign.accounts INCLUDING ALL);
  CREATE TABLE IF NOT EXISTS esign.passkeys (LIKE esign.accounts INCLUDING ALL);
  -- Who was added, changed or removed, by whom and from where. The service may add rows and never change or delete one.
  CREATE TABLE IF NOT EXISTS esign.member_changes (account_id text, id text, seq bigint GENERATED ALWAYS AS IDENTITY, data jsonb NOT NULL, PRIMARY KEY(account_id,id));
`;
export const memberIndexes = `
  -- One person for each address and company. Somebody who was removed keeps the row, and a new one with the same address is somebody else.
  CREATE UNIQUE INDEX IF NOT EXISTS members_email_idx ON esign.members ((data->>'email'),account_id) WHERE data->>'removedAt' IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS sign_in_codes_hash_idx ON esign.sign_in_codes ((data->>'codeHash'));
  CREATE INDEX IF NOT EXISTS sign_in_codes_member_idx ON esign.sign_in_codes (account_id,(data->>'memberId'));
  CREATE UNIQUE INDEX IF NOT EXISTS sign_ins_token_idx ON esign.sign_ins ((data->>'tokenHash'));
  CREATE INDEX IF NOT EXISTS sign_ins_member_idx ON esign.sign_ins (account_id,(data->>'memberId'));
  CREATE UNIQUE INDEX IF NOT EXISTS passkeys_credential_idx ON esign.passkeys ((data->>'credentialId'));
  CREATE INDEX IF NOT EXISTS passkeys_member_idx ON esign.passkeys (account_id,(data->>'memberId'));
`;
export const memberRights = (role: string) => `
  GRANT UPDATE ON esign.members, esign.sign_in_codes, esign.sign_ins, esign.passkeys TO ${role};
  GRANT USAGE ON SEQUENCE esign.member_changes_seq_seq TO ${role};
`;

/** Before the company is known there is only one question: where to look. Nothing of the record itself is given out. In a closed account nobody signs in. */
const where = (table: string, field: string) => `SELECT account_id,id FROM esign.${table} x WHERE NOT EXISTS(SELECT 1 FROM esign.closures c WHERE c.account_id=x.account_id) AND data->>'${field}'=`;
export const memberFunctions = [
  ['find_members', 'e text', 'TABLE(account_id text,id text)', where('members', 'email') + "e AND data->>'removedAt' IS NULL ORDER BY account_id"],
  ['find_sign_in_code', 'h text', 'TABLE(account_id text,id text)', where('sign_in_codes', 'codeHash') + 'h'],
  ['find_sign_in', 'h text', 'TABLE(account_id text,id text)', where('sign_ins', 'tokenHash') + 'h'],
  ['find_passkey', 'c text', 'TABLE(account_id text,id text)', where('passkeys', 'credentialId') + 'c'],
] as const;
/** Part of the daily clean-up. Both stop working long before they are a day old. */
export const memberCleanUp = ['sign_in_codes', 'sign_ins'].map(table => `; DELETE FROM esign.${table} WHERE (data->>'createdAt')::timestamptz < n - interval '1 day'`).join('');

/** What a session of a member depends on. Null for anything that is missing or says too little, so that it never reads as "still allowed". */
export const memberStanding = `'member',(SELECT CASE WHEN m.data ?& ARRAY['role','removedAt'] THEN jsonb_build_object('role',m.data->'role','removedAt',m.data->'removedAt') END
    FROM esign.members m WHERE m.account_id=s.account_id AND m.id=s.data->'person'->>'id'),
  'signIn',(SELECT CASE WHEN i.data ?& ARRAY['memberId','stage','method','createdAt','lastUsedAt','endedAt'] THEN i.data-'tokenHash' END
    FROM esign.sign_ins i WHERE i.account_id=s.account_id AND i.id=s.data->>'signInId')`;

export function memberTx(q: (sql: string, args?: unknown[]) => Promise<pg.QueryResult>, account: string): MemberTx {
  const own = (record: { accountId: string }) => { if (record.accountId !== account) throw new Error('Account mismatch'); };
  const insert = async (table: string, record: { id: string; accountId: string }) => {
    own(record);
    await q(`INSERT INTO esign.${table}(account_id,id,data) VALUES($1,$2,$3)`, [account, record.id, record]);
  };
  const update = async (table: string, record: { id: string; accountId: string }) => {
    own(record);
    if (!(await q(`UPDATE esign.${table} SET data=$2 WHERE id=$1`, [record.id, record])).rowCount) throw new Error('Record not found');
  };
  const list = async <T>(sql: string, args: unknown[] = []) => (await q(sql, args)).rows.map(row => row.data as T);
  const end = async (table: string, memberId: string, now: string, field: string) =>
    (await q(`UPDATE esign.${table} SET data=data||jsonb_build_object('${field}',$2::text) WHERE data->>'memberId'=$1 AND data->>'${field}' IS NULL`, [memberId, now])).rowCount ?? 0;
  return {
    async lockMembers() { await q("SELECT pg_advisory_xact_lock(hashtextextended('esign.members:' || $1,0))", [account]); },
    listMembers: () => list<StoredMember>("SELECT data FROM esign.members WHERE data->>'removedAt' IS NULL ORDER BY data->>'name',id"),
    async getMember(id) { return (await list<StoredMember>('SELECT data FROM esign.members WHERE id=$1', [id]))[0] ?? null; },
    insertMember: member => insert('members', member),
    updateMember: member => update('members', member),
    async recordMemberChange(change: MemberChange) { await insert('member_changes', change); },
    listMemberChanges: () => list<MemberChange>('SELECT data FROM esign.member_changes ORDER BY seq'),

    insertSignInCode: code => insert('sign_in_codes', code),
    async getSignInCode(id) { return (await list<StoredSignInCode>('SELECT data FROM esign.sign_in_codes WHERE id=$1', [id]))[0] ?? null; },
    async recordSignInDelivery(id, delivery) { await q("UPDATE esign.sign_in_codes SET data=jsonb_set(data,'{delivery}',to_jsonb($2::text)) WHERE id=$1", [id, delivery]); },
    listSignInCodes: memberId => list<StoredSignInCode>("SELECT data FROM esign.sign_in_codes WHERE data->>'memberId'=$1 AND data->>'endedAt' IS NULL ORDER BY data->>'createdAt'", [memberId]),
    endSignInCodes: (memberId, now) => end('sign_in_codes', memberId, now, 'endedAt'),

    insertSignIn: signIn => insert('sign_ins', signIn),
    async getSignIn(id) { return (await list<StoredSignIn>('SELECT data FROM esign.sign_ins WHERE id=$1', [id]))[0] ?? null; },
    async confirmSignIn(id, now) { await q("UPDATE esign.sign_ins SET data=data||jsonb_build_object('confirmedAt',$2::text) WHERE id=$1 AND data->>'endedAt' IS NULL", [id, now]); },
    async touchSignIn(id, now) {
      await q("UPDATE esign.sign_ins SET data=jsonb_set(data,'{lastUsedAt}',to_jsonb($2::text)) WHERE id=$1 AND data->>'endedAt' IS NULL AND data->>'lastUsedAt'<$2", [id, now]);
    },
    async endSignIn(id, now) { return !!(await q("UPDATE esign.sign_ins SET data=data||jsonb_build_object('endedAt',$2::text) WHERE id=$1 AND data->>'endedAt' IS NULL", [id, now])).rowCount; },
    endSignIns: (memberId, now) => end('sign_ins', memberId, now, 'endedAt'),

    insertPasskey: passkey => insert('passkeys', passkey),
    listPasskeys: memberId => list<StoredPasskey>("SELECT data FROM esign.passkeys WHERE data->>'removedAt' IS NULL AND ($1::text IS NULL OR data->>'memberId'=$1) ORDER BY data->>'createdAt',id", [memberId ?? null]),
    async getPasskey(id) { return (await list<StoredPasskey>('SELECT data FROM esign.passkeys WHERE id=$1', [id]))[0] ?? null; },
    removePasskeys: (memberId, now) => end('passkeys', memberId, now, 'removedAt'),
  };
}
