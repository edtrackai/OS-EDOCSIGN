import { expect, it } from 'vitest';
import { freePort } from './integration-fixture.js';

it('never gives out the same port twice, also to callers at the same time', async () => {
  // More callers than numbers. Another program may have some of these ports.
  const answers = await Promise.allSettled(Array.from({ length: 9 }, () => freePort(21_000, 21_008)));
  const ports = answers.flatMap(answer => answer.status === 'fulfilled' ? [answer.value] : []);
  expect(ports.length).toBeGreaterThan(0);
  expect(ports.length).toBeLessThan(9);
  expect(new Set(ports).size).toBe(ports.length);
});
