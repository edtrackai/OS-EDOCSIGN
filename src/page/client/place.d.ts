import type { LinkRouteName } from '../../contract/routes.js';
import type { PlacementInput } from '../../contract/model.js';
export function placement(call: (name: LinkRouteName, body?: unknown) => Promise<unknown>,
  options?: { key?: string; active?: () => boolean; saved?: () => unknown; intro?: string; start?: PlacementInput }): Promise<{ dispose(): void } | undefined>;
