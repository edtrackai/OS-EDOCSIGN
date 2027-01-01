import type { Server } from 'node:http';
import type { WebhookEvent } from '../../src/contract/index.js';
export function createWebhookReceiver(options: { secret: string; onEvent?: (event: WebhookEvent) => void | Promise<void> }): Server;
