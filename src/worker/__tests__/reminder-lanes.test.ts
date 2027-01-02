import { expect, it, vi } from 'vitest';
import pg from 'pg';
import { databaseUrl } from '../../store/__tests__/database.js';
import { fixture } from '../../lifecycle/__tests__/fixture.js';
import { createWorker } from '../index.js';

it.skipIf(!databaseUrl)('a customer with hundreds of reminders does not go before everybody else, and the worker looks for new ones by itself', async () => {
  const f = await fixture(), admin = new pg.Client({ connectionString: f.db.adminUrl });
  await admin.connect();
  const nothing = async () => {}, done: string[] = [], remindDue = vi.fn(async () => 0);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const add = (account: string, name: string, count: number, minutes: number) => admin.query(`INSERT INTO esign.jobs(account_id,id,data,due)
    SELECT $1,$2||g,jsonb_build_object('kind','remind_signer','accountId',$1::text,'requestId',$2||g),now()-make_interval(mins=>$4::int) FROM generate_series(1,$3::int) g`, [account, name, count, minutes]);
  const worker = createWorker({
    system: f.db.store.system,
    signing: { runInviteSigner: nothing, runNotifyOutcome: nothing, runFinalise: nothing, expireDue: async () => 0, remindDue,
      // One email takes long. While it does, its customer has one in work and the other customer has none.
      async runRemindSigner(job) { done.push(job.requestId); if (job.requestId === 'other1') release(); await (done.length === 1 ? held : new Promise(resolve => setTimeout(resolve, 5))); } },
    webhooks: { runFanOut: nothing, runDelivery: nothing }, clock: { now: () => new Date() }, logger: { info() {}, warn() {}, error() {} }, retryDelaySeconds: () => null,
  });
  try {
    await add(f.caller.accountId, 'busy', 200, 10);
    await add(f.other.accountId, 'other', 1, 0);
    worker.start();
    await vi.waitFor(() => expect(done).toContain('other1'), { timeout: 10_000 });
    expect(done.indexOf('other1')).toBeLessThan(4);
    expect(remindDue).toHaveBeenCalledWith(100);
  } finally { release(); await worker.stop(); await admin.end(); await f.db.close(); }
}, 30_000);
