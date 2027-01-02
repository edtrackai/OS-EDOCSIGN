import { expect, it, vi } from 'vitest';
import { identity, keyPem } from './certificates.js';

const started = vi.hoisted(() => [] as { env?: unknown; workerData?: unknown }[]);
vi.mock('node:worker_threads', async original => {
  const actual = await original<typeof import('node:worker_threads')>();
  return { ...actual, Worker: class extends actual.Worker { constructor(file: URL, options: import('node:worker_threads').WorkerOptions) { started.push(options); super(file, options); } } };
});

it('the PDF worker gets neither the settings of the service nor the key', async () => {
  const { engine, fixture, instant } = await import('../../pdf/fixtures.js'), { signerFor } = await import('./judge.js');
  const seal = identity('Example seal');
  process.env.PDF_SIGNING_KEY = keyPem(seal);
  try { await engine.seal(await fixture(), { signer: signerFor([seal]), signedAt: instant }); }
  finally { delete process.env.PDF_SIGNING_KEY; }
  expect(started.map(({ workerData }) => (workerData as { operation: string }).operation)).toEqual(['inspect', 'seal', 'certificate']);
  for (const { env, workerData } of started) {
    expect(env).toEqual({});
    expect(Object.keys((workerData as { input?: { signing?: object } }).input?.signing ?? {})).not.toContain('signer');
    expect(JSON.stringify(workerData)).not.toContain(seal.key.export({ type: 'pkcs8', format: 'der' }).toString('base64'));
  }
  expect(Object.keys((started[1]!.workerData as { input: { signing: object } }).input.signing).sort()).toEqual(['certificate', 'reservedBytes', 'signedAt']);
}, 30_000);
