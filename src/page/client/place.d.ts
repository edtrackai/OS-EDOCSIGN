import type { LinkRouteName } from '../../contract/routes.js';
export function placement(call: (name: LinkRouteName, body?: unknown) => Promise<unknown>,
  options?: { key?: string; active?: () => boolean; saved?: () => unknown }): Promise<{ dispose(): void } | undefined>;
