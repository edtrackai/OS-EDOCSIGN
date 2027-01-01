import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { fixture } from './fake.js';

it('does not connect when the job is cancelled while DNS is pending', async () => {
  let resolveDns!: () => void;
  let entered!: () => void;
  const pending = new Promise<void>(resolve => { resolveDns = resolve; });
  const resolving = new Promise<void>(resolve => { entered = resolve; });
  let calls = 0;
  let sent = 0;
  const f = fixture(async () => {
    if (++calls === 2) { entered(); await pending; }
    return [{ address: '8.8.8.8', family: 4 }];
  }, async () => { sent++; return 204; });
  await f.create();
  await f.fanOut();
  const controller = new AbortController();
  const work = f.service.runDelivery(f.delivery(), controller.signal);
  const outcome = work.then(() => 'sent', () => 'cancelled');
  await resolving;
  controller.abort();
  try {
    expect(await Promise.race([outcome, delay(250).then(() => 'waiting')])).toBe('cancelled');
  } finally {
    resolveDns();
    await outcome;
  }
  expect(sent).toBe(0);
});

it('does not start a fan-out for a cancelled job', async () => {
  const f = fixture();
  await f.create();
  const controller = new AbortController();
  controller.abort();
  await expect(f.service.runFanOut({ kind: 'fan_out_event', accountId: f.caller.accountId, event: f.event }, controller.signal)).rejects.toThrow();
  expect(f.jobs).toHaveLength(0);
});

it('bounds an unresponsive resolver independently of the delivery network budget', async () => {
  const f = fixture(async () => new Promise(() => {}));
  const keepAlive = setInterval(() => {}, 100);
  try {
    await expect(f.create()).rejects.toMatchObject({ code: 'unavailable' });
    expect(f.records.size).toBe(0);
  } finally {
    clearInterval(keepAlive);
  }
}, 6000);
