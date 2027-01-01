import { Router, static as serveStatic } from 'express';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAGE_ROUTES } from '../contract/index.js';

const client = fileURLToPath(new URL('./client/', import.meta.url));
const pdf = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));

export function createPageRouter(): Router {
  const router = Router();
  const headers = {
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; worker-src 'self'; font-src 'self' data:; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  for (const path of [PAGE_ROUTES.sign, PAGE_ROUTES.place, PAGE_ROUTES.files]) {
    router.get(path, (_req, res) => {
      res.set(headers).sendFile(join(client, 'index.html'), { cacheControl: false });
    });
  }
  // Workers need their own CSP. HTTP supplies the versioned library and modules.
  router.get(new RegExp(`^${PAGE_ROUTES.assets}/[a-f0-9]{24}/pdf-worker-entry\\.js$`), (_req,res) => {
    res.set(headers).type('application/javascript').send("import './pdf-worker.js';");
  });
  // The HTTP asset middleware owns JavaScript, styles, routes and decoders.
  // PDF.js also fetches binary font, character map and colour profile resources.
  for (const directory of ['cmaps', 'standard_fonts', 'iccs']) {
    const prefix = new RegExp(`^${PAGE_ROUTES.assets}/(?:[a-f0-9]{24}/)?pdf/${directory}`);
    router.use(prefix, (_req, res, next) => {
      res.set(headers).set('Cache-Control','public, max-age=0, must-revalidate');
      next();
    }, serveStatic(join(pdf, directory), { cacheControl: false, index: false }));
  }
  return router;
}
