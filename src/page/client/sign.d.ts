import type { LinkRouteName } from '../../contract/routes.js';
export function signing(call: (name: LinkRouteName, body?: unknown) => Promise<unknown>): Promise<void>;
