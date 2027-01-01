import { issueMessage } from './form-issues.js';
import { button, content, element, screen } from './dom.js';
import { errorMessage, printableTime, saveBytes, verifyFile } from './logic.js';

export async function files(call) {
  const view = await call('openFiles');
  screen(view.title, 'Signed files for ' + view.signerName + ', sender named in the request: ' + view.senderName);
  element('p', 'Completion recorded ' + printableTime(view.completedAt) + '. Download by ' + printableTime(view.expiresAt) + '.', content);
  element('p', 'The separate Ed25519 proof shows that the holder of this service’s proof key signed the fingerprints of the exact original document, presented PDF, sealed PDF and certificate together with the completion time recorded by the service. It does not show when or whether the files were sent to anyone.', content);
  const labels = { sealed: 'Signed document (PDF)', certificate: 'Certificate (PDF)', proof: 'Proof (JSON)' };
  for (const entry of view.files) {
    const section = element('section',undefined,content);
    element('h2',labels[entry.file],section);
    element('p',Math.ceil(entry.size/1024) + ' KiB',section);
    const feedback = element('p','',section);
    feedback.setAttribute('role','status');
    let busy = false;
    const download = button('Download ' + labels[entry.file],section,async () => {
      if (busy) return;
      busy = true;
      download.setAttribute('aria-disabled','true');
      try {
        const bytes = await call('readSignedFile',undefined,{file:entry.file,progress:message=>{ feedback.textContent=message; }});
        await verifyFile(bytes,entry.size,entry.sha256);
        saveBytes(bytes,entry.file === 'proof' ? 'proof.json' : entry.file + '.pdf',entry.file === 'proof' ? 'application/json' : 'application/pdf');
        feedback.textContent='File matches the recorded hash. Download requested.';
      } catch(error) { feedback.textContent=issueMessage(error)||errorMessage(error.code); }
      finally { busy=false;download.setAttribute('aria-disabled','false');download.focus(); }
    });
  }
}
