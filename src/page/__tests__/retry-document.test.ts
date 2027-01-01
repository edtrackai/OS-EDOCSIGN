import { expect, it, vi } from 'vitest';
import { retryDocument } from '../client/retry-document.js';

const busyResponse = () => new Response(null, { status: 503, headers: { 'Retry-After': '5' } });
it('waits the instructed time and retries only busy document responses', async () => {
  const send = vi.fn().mockResolvedValueOnce(busyResponse()).mockResolvedValueOnce(new Response('PDF'));
  const busy = vi.fn(), wait = vi.fn(async () => {});
  expect(await (await retryDocument(send, busy, wait)).text()).toBe('PDF');
  expect(wait).toHaveBeenCalledExactlyOnceWith(5000);
  expect(busy).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('busy'));
  expect(send).toHaveBeenCalledTimes(2);
});
it('stops after five retries, leaving a busy response for the Try again screen', async () => {
  const send = vi.fn(async () => busyResponse()), wait = vi.fn(async () => {});
  expect((await retryDocument(send, vi.fn(), wait)).status).toBe(503);
  expect(send).toHaveBeenCalledTimes(6);
  expect(wait).toHaveBeenCalledTimes(5);
  const refused = vi.fn(async () => new Response(null, { status: 404 }));
  expect((await retryDocument(refused, vi.fn(), wait)).status).toBe(404);
  expect(refused).toHaveBeenCalledTimes(1);
});
