import { expect, it, vi } from 'vitest';
import { serve } from '../server.js';
it('serves HTTP and drains the worker before closing storage', async () => {
  const events: string[] = [];
  const result = await serve((_, response) => response.end('ok'), 0,
    { ping: async () => {}, close: async () => { events.push('store'); } },
    { start() {}, async stop() { events.push('worker'); } },
    { info: vi.fn(), warn: vi.fn(), error: vi.fn() });
  try {
    const address = result.server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');
    expect(await (await fetch(`http://localhost:${address.port}`)).text()).toBe('ok');
  } finally { await Promise.all([result.close(), result.close()]); }
  expect(events).toEqual(['worker', 'store']);
});
it('closes storage and HTTP even if a running job cannot drain', async () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const close = vi.fn(async () => {});
  const result = await serve(() => {}, 0,
    { ping: async () => {}, close },
    { start() {}, stop: () => new Promise<void>(() => {}), pending:()=>[{kind:'deliver_event'}] },
    logger, 10);
  await result.close();
  expect(close).toHaveBeenCalledTimes(1);
  expect(result.server.listening).toBe(false);
  expect(logger.warn).toHaveBeenCalledWith('shutdown_drain_timeout',{kind:'deliver_event'});
});
