import { EsignError } from '../contract/index.js';
import type { Logger, Look, LookService, PdfEngine, Store, StoredLook } from '../contract/index.js';
import { lookColours } from './colours.js';

/** What a page needs to know. It is left out when nothing was set. */
function lookOf(stored: StoredLook | null): Look | undefined {
  if (!stored?.accentColor && !stored?.logo) return undefined;
  return { ...(stored.accentColor ? { colours: lookColours(stored.accentColor) } : {}), ...(stored.logo ? { logo: stored.logo } : {}) };
}

/** The logo and the colour of an account. Nothing here may ever be the reason that somebody cannot sign or gets no email. */
export function createLookService({ store, pdf, logger }: { store: Store; pdf: Pick<PdfEngine, 'redrawLogo'>; logger: Logger }): LookService {
  const get = async (accountId: string) => await store.forAccount(accountId, tx => tx.getLook()) ?? { accentColor: null, logo: null };
  return {
    get: caller => get(caller.accountId),
    async setColour(caller, { accentColor }) {
      await store.forAccount(caller.accountId, tx => tx.saveAccentColor(accentColor?.toLowerCase() ?? null));
      return get(caller.accountId);
    },
    async setLogo(caller, png, stillAllowed) {
      const logo = await pdf.redrawLogo(png);
      await stillAllowed();
      await store.forAccount(caller.accountId, tx => tx.saveLogo(logo));
      return get(caller.accountId);
    },
    removeLogo: caller => store.forAccount(caller.accountId, tx => tx.saveLogo(null)),
    async readLogo(accountId) {
      const logo = await store.forAccount(accountId, tx => tx.readLogo());
      if (!logo) throw new EsignError('not_found');
      return logo;
    },
    async dress(account, view) {
      try {
        const accountId = typeof account === 'string' ? account : await account();
        const look = accountId === null ? undefined : await store.forAccount(accountId, async tx => {
          const found = lookOf(await tx.getLook());
          // A logo never stands without a name.
          return found?.logo && !('senderName' in view || 'accountName' in view) ? { ...found, name: (await tx.getAccount()).name } : found;
        });
        return look ? { ...view, look } : view;
      } catch (error) {
        logger.warn('look_unavailable', { error });
        return view;
      }
    },
  };
}
