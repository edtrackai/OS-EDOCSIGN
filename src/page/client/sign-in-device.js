import { routes } from './sign-in-routes.js';

export async function call(name, body = {}) {
  let response;
  try {
    response = await fetch(routes[name].path, { method: routes[name].method, credentials: 'same-origin', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw { code: 'connection' }; }
  if (response.ok) return response.status === 204 ? null : response.json();
  const problem = await response.json().catch(() => ({}));
  throw { code: problem.error?.code ?? 'unknown', message: problem.error?.message, issues: problem.error?.issues };
}

const binary = buffer => { let text = ''; for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte); return btoa(text); };
const encode = buffer => binary(buffer).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const decode = text => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
const known = ids => ids.map(id => ({ type: 'public-key', id: decode(id) }));

function check() {
  if (typeof PublicKeyCredential === 'undefined' || typeof AuthenticatorAttestationResponse === 'undefined' || !('getPublicKey' in AuthenticatorAttestationResponse.prototype))
    throw { code: 'device', message: 'This browser cannot sign in with a device. Use a current version of Chrome, Edge, Firefox or Safari.' };
}
/** The browser's own wording is never shown. It also does not say whether somebody cancelled or the time ran out. */
async function ask(work) {
  let credential;
  try { credential = await work(); }
  catch (error) {
    throw { code: 'device', message: error?.name === 'InvalidStateError' ? 'This device is already set up for you. Use the button “Sign in with this device”.'
      : error?.name === 'NotAllowedError' ? 'Nothing happened: it was cancelled, took too long, or this device has no key for this page. Try again.'
      : 'The device could not do this. Try again, or use another device.' };
  }
  if (!credential) throw { code: 'device', message: 'The device gave no answer. Try again.' };
  return credential;
}

/** Each try begins with a new question from the service, because every one is taken only once. */
export async function addDevice(setupCode, personId) {
  check();
  const proof = setupCode === undefined ? {} : { setupCode }, options = await call('startDevice', proof);
  // The cookie belongs to the whole browser. In another tab somebody else may have signed in since this page was opened.
  if (personId !== undefined && atob(options.user.id.replaceAll('-', '+').replaceAll('_', '/')) !== personId)
    throw { code: 'device', message: 'Somebody else signed in with this browser in the meantime. Load this page again.' };
  const made = await ask(() => navigator.credentials.create({ publicKey: {
    challenge: decode(options.challenge), rp: options.rp, user: { ...options.user, id: decode(options.user.id) },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }], excludeCredentials: known(options.existing),
    // Kept on the device, so that nobody has to type an address, and only after the device checked who is there.
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' }, attestation: 'none', timeout: 240_000,
  } }));
  const key = made.response.getPublicKey();
  if (!key) throw { code: 'device', message: 'This device uses a kind of key that is not supported here. Use another device.' };
  await call('saveDevice', { ...proof, credential: { id: made.id, clientData: encode(made.response.clientDataJSON), authenticatorData: encode(made.response.getAuthenticatorData()), publicKey: binary(key) } });
}
/** For signing in, and to confirm who is there. */
export async function useDevice(start, finish) {
  check();
  const options = await call(start);
  const used = await ask(() => navigator.credentials.get({ publicKey: { challenge: decode(options.challenge), rpId: options.rpId, allowCredentials: known(options.credentials ?? []), userVerification: 'required', timeout: 240_000 } }));
  const { clientDataJSON, authenticatorData, signature, userHandle } = used.response;
  await call(finish, { credential: { id: used.id, clientData: encode(clientDataJSON), authenticatorData: encode(authenticatorData), signature: encode(signature), userHandle: userHandle?.byteLength ? encode(userHandle) : null } });
}
