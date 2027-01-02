import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL) {
    const candidate = new URL(specifier.slice(0, -3) + '.ts', context.parentURL);
    if (existsSync(fileURLToPath(candidate))) return next(candidate.href, context);
  }
  return next(specifier, context);
} });
// Works on one row until the named step, and stays there until somebody ends the process.
const { services } = await import('./fixture.ts');
const { TEST_CHILD_DATABASE: serviceUrl, TEST_CHILD_LINK_KEY: linkKey, TEST_CHILD_STEP: wanted, TEST_CHILD_NOW: now } = process.env;
setInterval(() => {}, 1000);
const { worker } = await services({ serviceUrl, linkKey: Buffer.from(linkKey, 'hex'), now: () => new Date(now), gate: async step => { if (step === wanted) { process.send('held'); await new Promise(() => {}); } } });
await worker.tick(['send_batch_row']);
// There was nothing to hold.
process.exit(1);
