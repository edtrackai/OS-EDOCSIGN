import pg from 'pg';
import { expect, it } from 'vitest';
import { database, databaseUrl } from '../../store/__tests__/database.js';
import { migrate } from '../../store/index.js';

it.skipIf(!databaseUrl)('an expired lease cannot complete, fail or extend the newer claim', async () => {
  const db = await database();
  const admin = new pg.Client({ connectionString: db.adminUrl });
  await admin.connect();
  try {
    await db.store.forAccount('a', tx => tx.enqueue({kind:'finalise_request',accountId:'a',requestId:'r'}));
    const [old] = await db.store.system.claimJobs(1, 60);
    await admin.query("UPDATE esign.jobs SET lease=clock_timestamp()-interval '1 second' WHERE id=$1", [old!.id]);
    expect(await db.store.system.extendClaim(old!.id, old!.attempt, 60)).toBe(false);
    expect(await db.store.system.completeClaim(old!.id, old!.attempt)).toBe(false);
    const [current] = await db.store.system.claimJobs(1, 60);
    expect(current?.id).toBe(old?.id);
    expect(current?.attempt).toBeGreaterThan(old!.attempt);
    expect(await db.store.system.completeClaim(old!.id, old!.attempt)).toBe(false);
    expect(await db.store.system.failClaim(old!.id, old!.attempt, 'stale', null)).toBe(false);
    expect(await db.store.system.extendClaim(old!.id, old!.attempt, 60)).toBe(false);
    expect(await db.store.system.completeClaim(current!.id, current!.attempt)).toBe(true);
    expect(await db.store.system.claimJobs(1, 60)).toHaveLength(0);
  } finally { await admin.end(); await db.close(); }
});

it.skipIf(!databaseUrl)('upgrading removes access to an old unfenced job function without deleting jobs', async () => {
  const db = await database();
  const admin = new pg.Client({ connectionString: db.adminUrl });
  await admin.connect();
  try {
    await admin.query("CREATE FUNCTION esign.complete(j text) RETURNS boolean LANGUAGE sql SECURITY DEFINER AS 'SELECT true'");
    await admin.query('GRANT EXECUTE ON FUNCTION esign.complete(text) TO "' + db.role + '"');
    await expect(db.sql.query("SELECT esign.complete('old')")).resolves.toBeDefined();
    await db.store.forAccount('a', tx => tx.enqueue({ kind: 'finalise_request', accountId: 'a', requestId: 'r' }));
    await migrate(admin, db.role);
    await expect(db.sql.query("SELECT esign.complete('old')")).rejects.toMatchObject({ code: '42501' });
    const [job] = await db.store.system.claimJobs(1, 60);
    expect(job?.attempt).toBe(1);
    expect(await db.store.system.completeClaim(job!.id, job!.attempt)).toBe(true);
  } finally { await admin.end(); await db.close(); }
});

it.skipIf(!databaseUrl)('manual requeue renews the retry budget without recycling an old attempt identity', async () => {
  const db = await database();
  try {
    await db.store.forAccount('a', tx => tx.enqueue({kind:'invite_signer',accountId:'a',requestId:'r',signerId:'s',linkGeneration:1}));
    const [old] = await db.store.system.claimJobs(1, 60);
    expect(await db.store.system.failClaim(old!.id, old!.attempt, 'test failure', null)).toBe(true);
    expect(await db.store.system.retryFailedJobs()).toBe(1);
    const [current] = await db.store.system.claimJobs(1, 60);
    expect(current).toMatchObject({ attempt: old!.attempt + 1, tries: 1, exhausted: false });
    expect(await db.store.system.completeClaim(old!.id, old!.attempt)).toBe(false);
    expect(await db.store.system.completeClaim(current!.id, current!.attempt)).toBe(true);
  } finally { await db.close(); }
});

it.skipIf(!databaseUrl)('release refunds only an owned execution try and never recycles a claim identity', async () => {
  const db = await database();
  const admin = new pg.Client({ connectionString: db.adminUrl });
  await admin.connect();
  try {
    await db.store.forAccount('a', tx => tx.enqueue({ kind: 'finalise_request', accountId: 'a', requestId: 'r' }));
    const [first] = await db.store.system.claimJobs(1, 60);
    expect(await db.store.system.releaseClaim(first!.id, first!.attempt, true)).toBe(true);
    expect(await db.store.system.releaseClaim(first!.id, first!.attempt, true)).toBe(false);
    const [second] = await db.store.system.claimJobs(1, 60);
    expect(second).toMatchObject({ attempt: first!.attempt + 1, tries: 1, exhausted: false });
    expect(await db.store.system.releaseClaim(first!.id, first!.attempt, true)).toBe(false);
    await admin.query("UPDATE esign.jobs SET tries=8,lease=clock_timestamp()-interval '1 second' WHERE id=$1", [second!.id]);
    expect(await db.store.system.releaseClaim(second!.id, second!.attempt, true)).toBe(false);
    const [exhausted] = await db.store.system.claimJobs(1, 60);
    expect(exhausted).toMatchObject({ tries: 8, exhausted: true });
    expect(await db.store.system.releaseClaim(exhausted!.id, exhausted!.attempt, false)).toBe(true);
    const [again] = await db.store.system.claimJobs(1, 60);
    expect(again).toMatchObject({ attempt: exhausted!.attempt + 1, tries: 8, exhausted: true });
    expect(await db.store.system.completeClaim(again!.id, again!.attempt)).toBe(true);
  } finally { await admin.end(); await db.close(); }
});
