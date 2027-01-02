import type { Logger } from '../contract/index.js';
import { createPdfSigner, problemOf } from './index.js';
import type { PdfSigningSettings } from './settings.js';
import { checkUse } from './usage.js';

const WARN_DAYS = 30, DAY = 86_400_000;

/**
 * Prepares the digital signature for a running service, and tries it once. Throws only when the outside signer uses another key
 * than the certificate, because every document would fail. Everything else can pass by itself, or must not stop people from
 * reading what they have, so it is logged.
 */
export async function startPdfSigner(settings: PdfSigningSettings, logger: Logger, now: () => Date = () => new Date()) {
  const signer = createPdfSigner(settings);
  const { unsure, nonRepudiation } = checkUse(settings.certificates[0]!.raw);
  if (!nonRepudiation) logger.warn('pdf_signing_certificate_without_non_repudiation');
  for (const purpose of unsure.slice(0, 10)) logger.warn('pdf_signing_certificate_unknown_purpose', { purpose });
  const look = () => {
    const state = signer.state(now());
    if (state.state === 'expired') logger.error('pdf_signing_certificate_expired');
    else if (state.state === 'too_early') logger.error('pdf_signing_certificate_not_valid_yet');
    else if (state.daysLeft < WARN_DAYS) logger.warn('pdf_signing_certificate_expires_soon', { count: state.daysLeft });
    return state.state === 'valid';
  };
  if (look()) {
    try { await signer.trial(); }
    catch (error) {
      if (problemOf(error) === 'EPDF_SIGNATURE_WRONG') throw new Error('The signer at PDF_SIGNING_URL does not use the key that belongs to PDF_SIGNING_CERTIFICATE', { cause: error });
      logger.warn('pdf_signing_trial_failed', { error });
    }
  }
  const timer = setInterval(look, DAY);
  timer.unref();
  return { signer, stop: () => clearInterval(timer) };
}
