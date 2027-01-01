import { createConnection } from 'node:net';
import { expect } from 'vitest';

export function stalledDownload(baseUrl: string, path: string, token: string) {
  const url = new URL(baseUrl);
  const socket = createConnection({ host: url.hostname, port: Number(url.port) });
  socket.on('error', () => {});
  socket.pause();
  socket.write('GET ' + path + ' HTTP/1.1\r\nHost: ' + url.host + '\r\nAuthorization: Bearer ' + token + '\r\n\r\n');
  return socket;
}

export async function expectUnavailable(response: Response | { status: number; headers: Headers; json(): Promise<unknown> }) {
  expect(response.status).toBe(503);
  expect(response.headers.get('retry-after')).toBe('5');
  expect(await response.json()).toMatchObject({ error: { code: 'unavailable' } });
}
