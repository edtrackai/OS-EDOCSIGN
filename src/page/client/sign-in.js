import { routes } from './sign-in-routes.js';
import { button, content, control, element, screen } from './dom.js';
import { singleAction } from './logic.js';
import { officeMessage } from './office-logic.js';
import { openScreens } from './office.js';

// For people who sign in to the service itself. The cookie is out of reach for scripts. Only the typed address is kept,
// in this tab, because phones reload the page while somebody looks for the code in their email. The code never is.
const ADDRESS = 'osedocsign-address';
const remember = value => { try { if (value) sessionStorage.setItem(ADDRESS, value); else sessionStorage.removeItem(ADDRESS); } catch { /* Without storage it has to be typed again. */ } };
const remembered = () => { try { return sessionStorage.getItem(ADDRESS) ?? ''; } catch { return ''; } };

async function call(name, body = {}) {
  let response;
  try {
    response = await fetch(routes[name].path, { method: routes[name].method, credentials: 'same-origin', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw { code: 'connection' }; }
  if (response.ok) return response.status === 204 ? null : response.json();
  const problem = await response.json().catch(() => ({}));
  throw { code: problem.error?.code ?? 'unknown', message: problem.error?.message, issues: problem.error?.issues };
}
const words = error => error?.code === 'rate_limited' ? 'Too many requests from your network. Please wait a minute.' : officeMessage(error);

/** One form with one button. Enter sends it, and what goes wrong is said below it. */
function form(label, work) {
  const box = element('form', undefined, element('section', undefined, content)), fields = element('div', undefined, box);
  box.noValidate = true;
  const actions = element('div', undefined, box); actions.className = 'actions';
  const go = element('button', label, actions); go.type = 'submit'; go.className = 'primary';
  const feedback = element('p', '', box); feedback.className = 'transcript'; feedback.setAttribute('role', 'alert'); feedback.tabIndex = -1;
  const once = singleAction();
  box.addEventListener('submit', event => {
    event.preventDefault();
    once(async () => {
      feedback.textContent = 'One moment…';
      try { await work(); if (box.isConnected) feedback.textContent = ''; }
      catch (error) { if (box.isConnected) { feedback.textContent = words(error); feedback.focus(); } }
    });
  });
  return { fields, actions };
}
function addressField(parent) {
  const email = control(parent, 'Your email address', 'input', 'email');
  email.autocomplete = 'username'; email.maxLength = 254; email.value = remembered();
  return email;
}
const typed = field => {
  const value = field.value.trim();
  if (!/^[^\s@]+@[^\s@]+$/.test(value)) { field.focus(); throw { code: 'email', message: 'Write your email address first, for example name@example.com.' }; }
  remember(value);
  return value;
};

function askForCode(message = '') {
  screen('Sign in', message);
  const { fields, actions } = form('Send me a code', async () => {
    await call('askSignInCode', { email: typed(email) });
    enterCode('If this address can sign in here, a code is on its way. It works for 60 minutes. If no new email comes, use a code from an earlier one: it may still work.');
  });
  const email = addressField(fields);
  button('I already have a code', actions, () => enterCode());
}
function enterCode(message = '') {
  screen('Enter your code', message);
  const { fields, actions } = form('Sign in', async () => {
    const address = typed(email);
    if (!code.value.trim()) { code.focus(); throw { code: 'code', message: 'Write the code from the email first.' }; }
    const { stage } = await call('enterSignInCode', { email: address, code: code.value.slice(0, 100) });
    remember('');
    if (stage === 'set_up') setUp(); else await open();
  });
  const email = addressField(fields), code = control(fields, 'Code from the email, for example K7QPM-3MXDR');
  code.autocomplete = 'one-time-code'; code.autocapitalize = 'characters'; code.spellcheck = false; code.maxLength = 100;
  button('Send me a new code', actions, () => askForCode());
}
function setUp() { screen('Set up this device', 'Managers sign in with a device that is set up for them.'); }

async function open(first = false) {
  try {
    const session = await call('openSignIn');
    // Always the list of documents. There is no address to go back to, so nobody can choose one for somebody else.
    await openScreens(session, askForCode, signOut);
  } catch (error) {
    if (error?.code !== 'office_session_ended') askForCode(words(error));
    else if (!first) askForCode('You were signed out. Sign in again to go on.');
    else if (remembered()) enterCode();
    else askForCode();
  }
}
async function signOut() {
  try { await call('endSignIn'); askForCode('You are signed out.'); }
  catch (error) { screen('You are still signed in', words(error)); button('Try again', content, signOut, true); }
}
open(true);
