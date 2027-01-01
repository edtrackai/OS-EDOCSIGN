import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { verifyWebhook } from './client.mjs';

/** A local example receiver. Use persistent event-ID deduplication in production. */
export function createWebhookReceiver({ secret, onEvent = () => {} }) {
  const seen = new Map();
  return createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/webhook') {
      res.writeHead(404).end();
      return;
    }
    try {
      let size = 0;
      const chunks = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1024 * 1024) {
          res.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      const event = verifyWebhook({ secret, headers: req.headers, rawBody: Buffer.concat(chunks) });
      if (!seen.has(event.id)) {
        const processing = Promise.resolve().then(() => onEvent(event));
        seen.set(event.id, processing);
      }
      try {
        await seen.get(event.id);
      } catch {
        seen.delete(event.id);
        res.writeHead(503).end();
        return;
      }
      res.writeHead(204).end();
    } catch {
      res.writeHead(400).end();
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const secret = process.env.WEBHOOK_SECRET;
  if (!secret) {
    console.error('WEBHOOK_SECRET is required');
    process.exitCode = 1;
  } else {
    createWebhookReceiver({ secret, onEvent: event => console.log(event.id, event.type) })
      .listen(8787, '127.0.0.1', () => console.log('Listening on http://127.0.0.1:8787/webhook'));
  }
}
