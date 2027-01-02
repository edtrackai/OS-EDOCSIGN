import { button, content, control, element, forgetMessages, screen } from './dom.js';
import { singleAction } from './logic.js';
import { officeMessage } from './office-logic.js';
import { openScreens } from './office.js';
import { peopleScreen } from './sign-in-people.js';
import { addDevice, call, useDevice } from './sign-in-device.js';

// For people who sign in to the service itself. The cookie is out of reach for scripts. Only the typed address is kept,
// in this tab, because phones reload the page while somebody looks for the code in their email. The code never is.
const ADDRESS = 'osedocsign-address';
const remember = value => { try { if (value) sessionStorage.setItem(ADDRESS, value); else sessionStorage.removeItem(ADDRESS); } catch { /* Without storage it has to be typed again. */ } };
const remembered = () => { try { return sessionStorage.getItem(ADDRESS) ?? ''; } catch { return ''; } };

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
      forgetMessages();
      feedback.textContent = 'One moment…';
      try { await work(); if (box.isConnected) feedback.textContent = ''; }
      catch (error) {
        if (error?.code === 'office_session_ended') { askForCode('You were signed out. Sign in again to go on.'); return; }
        if (box.isConnected) { feedback.textContent = words(error); feedback.focus(); }
      }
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

function askForCode(message = 'Sign in to send documents and have them signed.') {
  screen('Sign in', message);
  const { fields, actions } = form('Send me a code', async () => {
    await call('askSignInCode', { email: typed(email) });
    enterCode('If this address can sign in here, a code is on its way. It works for 60 minutes. If no new email comes, use a code from an earlier one: it may still work.');
  });
  const email = addressField(fields);
  button('I already have a code', actions, () => enterCode());
  const managers = element('section', undefined, content);
  element('h2', 'For managers', managers);
  element('p', 'Use the finger, face or PIN that unlocks this device. Do this only on your own device. The first time, ask for a code with your email address instead.', managers);
  const buttons = element('div', undefined, managers), feedback = element('p', '', managers); buttons.className = 'actions';
  feedback.className = 'transcript'; feedback.setAttribute('role', 'alert'); feedback.tabIndex = -1;
  const once = singleAction();
  button('Sign in with this device', buttons, () => once(async () => {
    forgetMessages();
    feedback.textContent = 'One moment…';
    try { await useDevice('startDeviceSignIn', 'enterWithDevice'); await open(); }
    catch (error) { if (feedback.isConnected) { feedback.textContent = words(error); feedback.focus(); } }
  }));
  element('p', 'Did you get a document to sign? Open the link in that email. You do not need to sign in here.', content);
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
function setUp() {
  screen('Set up this device', 'Managers sign in with their own device instead of a code. You do this once, within 10 minutes.');
  const { fields, actions } = form('Set up this device', async () => {
    if (!code.value.trim()) { code.focus(); throw { code: 'code', message: 'Write the setup code first.' }; }
    await addDevice(code.value.slice(0, 100));
    await open();
  });
  element('p', 'Enter the setup code. You get it from the person who added you, not by email. We never ask for it by phone or email.', fields);
  const code = control(fields, 'Setup code');
  code.autocomplete = 'off'; code.autocapitalize = 'characters'; code.spellcheck = false; code.maxLength = 100;
  element('p', 'Use the finger, face or PIN that unlocks this device. Do this only on your own device.', fields);
  button('Cancel', actions, () => signOut());
}

async function open(first = false) {
  try {
    const session = await call('openSignIn');
    if (session.stage === 'set_up') { setUp(); return; }
    // Always the list of documents. There is no address to go back to, so nobody can choose one for somebody else.
    await openScreens(session, askForCode, signOut, peopleScreen);
  } catch (error) {
    if (error?.code !== 'office_session_ended') askForCode(words(error));
    else if (!first) askForCode('You were signed out. Sign in again to go on.');
    else if (remembered()) enterCode();
    else askForCode();
  }
}
/** `memberId` is the person of this page. Somebody else who signed in with this browser in another tab stays signed in. */
async function signOut(memberId) {
  try { await call('endSignIn', { memberId }); askForCode('You are signed out.'); }
  catch (error) { screen('You are still signed in', words(error)); button('Try again', content, () => signOut(memberId), true); }
}
open(true);
