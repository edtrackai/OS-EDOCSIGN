import { issueMessage } from './form-issues.js';
import { linkClient } from './api.js';
import { button, content, screen, status } from './dom.js';
import { errorMessage } from './logic.js';
import { signing } from './sign.js';
import { placement } from './place.js';
import { files } from './files.js';
import { captureLink } from './session.js';

captureLink(window.location);
window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
window.addEventListener('hashchange', () => {
  if (location.hash) {
    captureLink(location);
    location.reload();
  }
});
const call = linkClient(window.location, message => { status.textContent = message; });
let starting=false;
async function start() {
  if(starting)return;
  starting=true;
  screen('Loading document', 'Please wait.');
  try {
    const open = location.pathname.startsWith('/sign/') ? signing : location.pathname.startsWith('/files/') ? files : placement;
    await open(call);
  } catch (error) {
    screen('Document unavailable', issueMessage(error)||errorMessage(error.code));
    if (error.code !== 'link_invalid') button('Try again', content, start);
  } finally {starting=false;}
}
start();
