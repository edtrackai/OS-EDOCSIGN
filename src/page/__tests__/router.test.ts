import express from 'express';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname,join } from 'node:path';
import { expect, it } from 'vitest';
import { createPageRouter } from '../index.js';
import { PAGE_ROUTES } from '../../contract/index.js';

it('serves all routes and same-origin assets with restrictive headers', async () => {
  const app = express();
  app.use(createPageRouter());
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No address');
    const base = 'http://127.0.0.1:' + address.port;
    for (const path of [PAGE_ROUTES.sign, PAGE_ROUTES.place,PAGE_ROUTES.files]) {
      const response = await fetch(base + path.replace(':requestId', 'req_' + 'a'.repeat(26)));
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('referrer-policy')).toBe('no-referrer');
      expect(response.headers.get('x-frame-options')).toBe('DENY');
      const policy = response.headers.get('content-security-policy');
      expect(policy).toContain("default-src 'none'");
      expect(policy).not.toContain('unsafe-inline');
      expect(response.headers.get('set-cookie')).toBeNull();
      expect(await response.text()).toContain('/assets/main.js');
    }
    const worker=await fetch(base+'/assets/'+'a'.repeat(24)+'/pdf-worker-entry.js');
    expect(worker.status).toBe(200);
    expect(worker.headers.get('content-security-policy')).toContain("connect-src 'self'");
    expect(worker.headers.get('content-security-policy')).not.toContain('unsafe-eval');
    expect(await worker.text()).toBe("import './pdf-worker.js';");
    const root=dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
    for(const file of ['standard_fonts/FoxitSerif.pfb','cmaps/78-EUC-H.bcmap','iccs/CGATS001Compat-v2-micro.icc']) {
      const response=await fetch(base+'/assets/'+'a'.repeat(24)+'/pdf/'+file);
      expect(response.status,file).toBe(200);
      expect(Buffer.from(await response.arrayBuffer()).equals(readFileSync(join(root,file)))).toBe(true);
      expect(response.headers.get('cache-control')).toContain('must-revalidate');
    }
    // These paths belong to HTTP's content-addressed asset middleware.
    for(const file of ['main.js','page.css','routes.js','pdf/pdf.mjs','pdf/pdf.worker.mjs','pdf/decoders/openjpeg_nowasm_fallback.js']){
      expect((await fetch(base+'/assets/'+file)).status).toBe(404);
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
