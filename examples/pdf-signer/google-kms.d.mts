import type { Server } from 'node:http';
export function createAdapter(options: { token: string; keyVersion: string; call?: typeof fetch }): Server;
