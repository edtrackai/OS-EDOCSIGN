import { element, button, control, content, goTo, screen } from './dom.js';
import { verifiedDocument, viewer } from './document.js';
import { errorMessage, singleAction, sameName, printableTime, saveBytes, drawingMeetsLimits } from './logic.js';
import { signingRequirements, mutationOutcome } from './reading.js';
import { readingKey, scopedKey, readTab, writeTab } from './session.js';
import { outcomePresentation } from './outcome-view.js';
import { formIssues,signingIssueLabel } from './form-issues.js';
import { inputForm, pagesOf } from './sign-inputs.js';
import { nextBar } from './next-bar.js';

export async function signing(call) {
  const terminalKey=scopedKey('signing-result'),uncertainKey=scopedKey('uncertain-actions'),pendingKey=scopedKey('pending-signing-action'),draftKey=scopedKey('signature-draft');
  const restored=readTab(uncertainKey,[]);
  let outcome=mutationOutcome(Array.isArray(restored)?restored:[]);
  const pending=readTab(pendingKey);
  if(pending==='submitSignature'||pending==='decline'){
    outcome.failure(pending,'connection');
    writeTab(uncertainKey,outcome.snapshot());writeTab(pendingKey,null);
  }
  const hadAttempt=Boolean(readTab(terminalKey)||outcome.snapshot().length);
  function clearOutcome(){outcome=mutationOutcome();writeTab(terminalKey,null);writeTab(pendingKey,null);writeTab(uncertainKey,null);}
  function showCurrent(result){
    const presentation=outcomePresentation(result);
    clearOutcome();
    if(!presentation)return false;
    writeTab(draftKey,null);writeTab(terminalKey,result.signerStatus==='signed'?'submitSignature':result.signerStatus==='declined'?'decline':null);
    screen(presentation.title,presentation.message);return true;
  }
  function unavailableOutcome(error){
    const remembered=readTab(terminalKey),uncertain=outcome.snapshot().length>0;
    if(error.code==='link_invalid'){
      writeTab(draftKey,null);
      if(remembered||uncertain){screen('Outcome unavailable','The service cannot find the outcome for this link. Ask the sender to confirm what happened.');return;}
      screen('Document unavailable',errorMessage(error.code));return;
    }
    const note=remembered==='submitSignature'?'This tab previously received confirmation of your signature. ':remembered==='decline'?'This tab previously received confirmation of your decline. ':uncertain?'This tab remembers sending a response. ':'';
    screen('Checking your outcome',note+'The service cannot be reached to check the current outcome. Trying again.');
    let timer,checking=false;
    const retry=()=>{if(checking)return;checking=true;clearTimeout(timer);void signing(call).catch(error=>unavailableOutcome(error));};
    button('Try again',content,retry);timer=setTimeout(retry,4000);
  }
  let view,bytes;
  try{
    if(showCurrent(await call('signingOutcome')))return;
  }catch(error){unavailableOutcome(error);return;}
  try{view=await call('openSigning');bytes=await call('readSigningDocument');}
  catch(error){
    if(error.code==='link_invalid'){
      try{if(showCurrent(await call('signingOutcome')))return;screen('Not signed yet','The service reports that you have not signed yet. Try opening the document again.');button('Try again',content,()=>void signing(call));return;}catch(outcomeError){unavailableOutcome(outcomeError);return;}
    }
    throw error;
  }
  const pdf = await verifiedDocument(bytes,view.documentSha256);
  if (pdf.numPages !== view.pages.length) {
    await pdf.destroy();
    throw {code:'hash'};
  }
  const storedDraft=readTab(draftKey);
  const draft=storedDraft?.hash===view.documentSha256?storedDraft:null;
  if(storedDraft&&!draft)writeTab(draftKey,null);
  screen(view.title,'Sender named on the invitation: '+view.senderName);
  if(hadAttempt)element('p','The service reports that you have not signed yet.',content).setAttribute('role','status');
  // Said before it, so that the words of a sender never look like ours.
  if(view.message){element('p','Message from the sender:',content).className='sender-says';element('p',view.message,content).className='sender-message';}
  element('p','Sign by '+printableTime(view.expiresAt)+'. Read every page before signing.',content);
  function copy(parent) {
    button('Save a copy (unsigned PDF)',parent,()=>saveBytes(bytes,'unsigned-document.pdf'));
  }
  // The document, and beside it on a wide screen everything that the signer does.
  document.documentElement.classList.add('signing-page');
  const both=element('div',undefined,content);both.className='signing';
  const reading=element('div',undefined,both),steps=element('div',undefined,both);reading.className='reading';steps.className='steps';
  const bar=nextBar(content);
  let remaining=view.pages.length,pageReady=false;
  const filling=inputForm(view,call,draft,edited=>{
    // The signature stands for the answers, so after a change the signer agrees again.
    if(edited){consent.checked=false;saveDraft();}
    documentView.overlay();update();
  });
  const ownFields=[...view.fields,...filling.boxes],otherFields=[...view.otherFields,...filling.otherBoxes];
  const displayFields=[...ownFields,...otherFields.map(field=>({...field,other:true}))];
  const documentView=viewer(reading,pdf,view.pages,()=>displayFields,(_,missing,rendered)=>{remaining=missing;pageReady=rendered;update();},false,readingKey(view.documentSha256),filling.printed,box=>{if(!filling.open(box))toSignature();});
  copy(documentView.more);
  if(ownFields.length){
    const actions=element('div',undefined,documentView.more);actions.className='actions';
    let index=-1;
    button('Next box',actions,async()=>{
      index=(index+1)%ownFields.length;const field=ownFields[index];
      if(await documentView.reveal(field)){
        fieldLabel.textContent='Box '+(index+1)+' of '+ownFields.length+', '+field.type+', page '+field.page;
      }
    });
    const fieldLabel=element('span','',actions);fieldLabel.setAttribute('role','status');
  }
  filling.build(steps,documentView,filling.boxes);
  const preview=element('section',undefined,steps);
  element('h2','What will be added and recorded',preview);
  const additions=element('ul',undefined,preview);
  if(view.addsSignaturePage)element('li','A signature page will be added at the end.',additions);
  const signatureEntries=[],dateEntries=[];
  let boxList=additions;
  if(displayFields.length>3){
    // Everybody can read the single boxes, and nobody has to scroll past them. What somebody filled in stays in sight.
    const all=element('details',undefined,element('li',undefined,additions));element('summary','All '+displayFields.length+' boxes',all);
    boxList=element('ul',undefined,all);
    // One line for each answer, however many places it stands in.
    const given=otherFields.filter(field=>(field.filledIn||field.type==='initials')&&field.text!==undefined),same=(one,two)=>['signerName','type','text'].every(name=>one[name]===two[name]);
    for(const [index,field] of given.entries())if(given.findIndex(each=>same(each,field))===index)element('li',field.signerName+' filled in '+field.type+' on '+pagesOf(given.filter(each=>same(each,field)))+': '+field.text,additions);
  }
  for(const [i,field] of displayFields.entries()){
    const owner=field.other?' of '+field.signerName:' (yours)';
    const text=field.text===undefined?'':': '+field.text;
    const description='Box '+(i+1)+', page '+field.page+': '+field.type+owner+text;
    const item=element('li',description,boxList);
    if(!field.other&&field.type==='signature')signatureEntries.push({item,description});
    if(!field.other&&field.type==='date')dateEntries.push({item,index:i,description:'Box '+(i+1)+', page '+field.page+': date (yours)'});
  }
  if(filling.boxes.length)element('li','What you fill in here. The certificate lists it with your name.',additions);
  if(view.otherInputs?.some(input=>input.answer===undefined))element('li','Boxes of others that are still empty are filled in when those people sign. The finished PDF shows them.',additions);
  const dateLine=element('li','Printed signing date: '+view.printedDate+'.',additions);
  element('li','If the PDF cannot print some letters in a name, those letters appear as codes instead.',additions);
  const signers=element('details',undefined,preview);
  element('summary','Signers: '+view.signers.filter(person=>person.status==='signed').length+' of '+view.signers.length+' signed',signers);
  const people=element('ul',undefined,signers);
  for(const person of view.signers){
    let detail=({waiting:'waiting for their turn',invited:'signing link available',viewed:'document offered for download',signed:'signed',declined:'declined'})[person.status]??person.status;
    if(person.signature?.method==='typed')detail+='; typed signature: '+person.signature.typedName;
    if(person.signature?.method==='drawn')detail+='; drawn signature';
    if(person.signedAt)detail+=' on '+printableTime(person.signedAt);
    element('li',person.order+'. '+person.name+': '+detail,people);
  }
  const form=element('section',undefined,steps);
  element('h2','Your signature',form);
  const method=control(form,'Signature method','select');
  for(const [value,label] of [['typed','Type your name'],['drawn','Draw your signature']]){
    const option=element('option',label,method);option.value=value;
  }
  const typedPanel=element('div',undefined,form);
  const typed=control(typedPanel,'Your name');
  element('p','Use Latin, Greek or Cyrillic letters. If your name cannot be printed, draw your signature.',typedPanel).className='hint';
  const typedIssue=element('p','',typedPanel);typedIssue.id='typed-issue';typed.setAttribute('aria-describedby',typedIssue.id);
  typed.maxLength=200;typed.autocomplete='name';
  method.value=draft?.method==='drawn'?'drawn':'typed';
  typed.value=typeof draft?.typedName==='string'?draft.typedName.slice(0,200):'';
  const differenceLabel=element('label',undefined,typedPanel);
  differenceLabel.hidden=true;
  const difference=element('input',undefined,differenceLabel);difference.type='checkbox';
  const differenceText=element('span',view.nameDifferenceStatement,differenceLabel);
  const differenceIssue=element('p','',typedPanel);differenceIssue.id='difference-issue';difference.setAttribute('aria-describedby',differenceIssue.id);
  let forceDifference=false;
  const drawing=element('div',undefined,form);drawing.hidden=true;
  element('p','Draw in the white area with your finger or pointer. Draw a continuous mark, not just a tap.',drawing);
  const canvas=element('canvas',undefined,drawing);canvas.id='drawing';canvas.width=600;canvas.height=180;
  canvas.setAttribute('role','img');canvas.setAttribute('aria-label','Signature drawing area');
  const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.strokeStyle='#466edc';ctx.lineWidth=3;ctx.lineCap='round';
  const imageIssue=element('p','',drawing);imageIssue.id='image-issue';canvas.setAttribute('aria-describedby',imageIssue.id);
  const drawingFeedback=element('p','',drawing);drawingFeedback.setAttribute('role','status');
  let drawn=false,pointer=null,strokeRect,drawingDirty=false,savedDrawing=null;
  function captureDrawing(){
    const {data}=ctx.getImageData(0,0,canvas.width,canvas.height);
    let left=canvas.width,top=canvas.height,right=-1,bottom=-1;
    for(let i=3;i<data.length;i+=4){
      if(!data[i])continue;
      const index=(i-3)/4,x=index%canvas.width,y=Math.floor(index/canvas.width);
      left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=Math.max(bottom,y);
    }
    if(right<0)return null;
    const width=right-left+1,height=bottom-top+1;
    const pixels=ctx.getImageData(left,top,width,height).data;
    let binary='';
    for(let i=0;i<pixels.length;i+=16384)binary+=String.fromCharCode(...pixels.subarray(i,i+16384));
    return {left,top,width,height,pixels:btoa(binary)};
  }
  function restoreDrawing(){
    try{
      const saved=draft?.drawing;
      if(!saved)return;
      const {left,top,width,height,pixels}=saved;
      if(![left,top,width,height].every(Number.isInteger)||left<0||top<0||width<=0||height<=0||left+width>canvas.width||top+height>canvas.height||typeof pixels!=='string'||pixels.length!==4*Math.ceil(width*height*4/3))return;
      const data=Uint8ClampedArray.from(atob(pixels),character=>character.charCodeAt(0));
      if(data.length!==width*height*4)return;
      ctx.putImageData(new ImageData(data,width,height),left,top);savedDrawing=saved;
      drawn=drawingMeetsLimits(ctx.getImageData(0,0,canvas.width,canvas.height));
      drawingFeedback.textContent=drawn?'':'Draw your signature larger.';
    }catch{ctx.clearRect(0,0,canvas.width,canvas.height);savedDrawing=null;}
  }
  function saveDraft(){
    if(finished||scopedKey('signature-draft')!==draftKey)return;
    if(drawingDirty){savedDrawing=captureDrawing();drawingDirty=false;}
    writeTab(draftKey,{hash:view.documentSha256,method:method.value,typedName:typed.value,drawing:savedDrawing,...filling.given()});
  }
  function xy(event,rect){return [(event.clientX-rect.left)*canvas.width/rect.width,(event.clientY-rect.top)*canvas.height/rect.height];}
  canvas.addEventListener('pointerdown',event=>{
    if(pointer!==null||busy)return;
    pointer=event.pointerId;canvas.setPointerCapture(pointer);
    strokeRect=canvas.getBoundingClientRect();
    ctx.beginPath();ctx.moveTo(...xy(event,strokeRect));
  });
  canvas.addEventListener('pointermove',event=>{
    if(pointer!==event.pointerId||busy)return;
    const rect=canvas.getBoundingClientRect();
    if(rect.width!==strokeRect.width||rect.height!==strokeRect.height){interruptDrawing();return;}
    const position=xy(event,rect);
    ctx.lineTo(...position);ctx.stroke();drawingDirty=true;imageIssue.textContent='';canvas.setAttribute('aria-invalid','false');
    drawn=drawingMeetsLimits(ctx.getImageData(0,0,canvas.width,canvas.height));
    drawingFeedback.textContent=drawn?'':'Draw your signature larger.';
    update();
  });
  function interruptDrawing(){
    if(pointer===null)return;
    const interrupted=pointer;pointer=null;
    if(canvas.hasPointerCapture(interrupted))canvas.releasePointerCapture(interrupted);
    drawingFeedback.textContent='The drawing area changed size or the stroke was interrupted. Your drawing is still here. Start another stroke to continue.';
    saveDraft();
  }
  canvas.addEventListener('pointerup',e=>{if(pointer===e.pointerId){pointer=null;saveDraft();}});
  for(const event of ['pointercancel','lostpointercapture'])canvas.addEventListener(event,e=>{if(pointer===e.pointerId)interruptDrawing();});
  window.addEventListener('resize',interruptDrawing);
  button('Clear drawing',drawing,()=>{if(!busy){ctx.clearRect(0,0,canvas.width,canvas.height);drawn=false;pointer=null;drawingDirty=false;savedDrawing=null;drawingFeedback.textContent='';saveDraft();update();}});
  // Right above the agreement, so that nobody gets there without passing it.
  element('p','The certificate records the name and email on the invitation, the internet address and browser details reported when you respond (if available), and the times recorded by the service. The service does not check your identity.',form);
  const consentLabel=element('label',undefined,form);
  const consent=element('input',undefined,consentLabel);consent.type='checkbox';consent.checked=false;
  element('span',view.consent.text,consentLabel);
  const consentIssue=element('p','',form);consentIssue.id='consent-issue';consent.setAttribute('aria-describedby',consentIssue.id);
  const feedback=element('p','',form);feedback.className='transcript';feedback.setAttribute('role','alert');feedback.tabIndex=-1;
  const requirements=element('p','',form);requirements.id='sign-requirements';requirements.setAttribute('role','status');
  const actions=element('div',undefined,form);actions.className='actions';
  const run=singleAction();
  let busy=false,finished=false,datePending=false;
  const dateRetry=button('Check the printed date',form,()=>run(async()=>{if(busy)return;busy=true;update();try{await refreshDate();}finally{busy=false;if(!finished)update();}}));dateRetry.hidden=true;
  const submit=button('Sign document',actions,()=>{
    if(busy||finished||submit.disabled)return;
    const signature=method.value==='typed'?{method:'typed',typedName:typed.value.trim(),...(difference.checked&&!differenceLabel.hidden?{nameDifferenceAccepted:true}:{})}:{method:'drawn',imagePng:canvas.toDataURL('image/png')};
    return act('submitSignature',{signature,consent:{version:view.consent.version,accepted:true},documentSha256:view.documentSha256,printedDate:view.printedDate,...filling.given(),...(view.earlierAnswersSha256?{earlierAnswersSha256:view.earlierAnswersSha256}:{})},feedback);
  },true);
  submit.setAttribute('aria-describedby',requirements.id);
  const declinePanel=element('section',undefined,steps);declinePanel.hidden=true;
  element('h2','Decline to sign',declinePanel);
  element('p','Declining ends the request for everyone and cannot be undone. Any reason you give goes on the record.',declinePanel);
  const reason=control(declinePanel,'Reason (optional)','textarea');reason.maxLength=500;
  const declineFeedback=element('p','',declinePanel);declineFeedback.id='decline-issue';declineFeedback.className='transcript';reason.setAttribute('aria-describedby',declineFeedback.id);declineFeedback.setAttribute('role','alert');declineFeedback.tabIndex=-1;
  const decline=button('Confirm decline',declinePanel,()=>{if(!busy&&!finished)act('decline',{reason:reason.value.trim()},declineFeedback);});
  const cancel=button('Cancel',declinePanel,()=>{if(!busy){declinePanel.hidden=true;openDecline.focus();}});
  const openDecline=button('Decline',actions,()=>{if(!busy){declinePanel.hidden=false;reason.focus();}});
  function toSignature(){goTo(method.value==='typed'?typed:method);}
  const places={Read:()=>documentView.readNext(),Add:toSignature,Tick:()=>goTo(consent)};
  function update(){
    const differs=method.value==='typed'&&Boolean(typed.value.trim())&&(!sameName(typed.value,view.signerName)||forceDifference);
    differenceLabel.hidden=!differs;
    const signed=method.value==='typed'?Boolean(typed.value.trim()):drawn;
    for(const {item,description} of signatureEntries)item.textContent=description+(method.value==='typed'&&typed.value.trim()?': '+typed.value.trim():method.value==='drawn'&&drawn?': drawn signature':'');
    // One list for the button and for the bar, in the order of the page. Each step knows where it is done.
    const missing=signingRequirements(remaining,view.pages.length,signed,consent.checked,busy).map(message=>({message,go:places[message.split(' ')[0]]}));
    const before=(word,...more)=>{const at=missing.findIndex(each=>each.message.startsWith(word));missing.splice(at<0?missing.length:at,0,...more);};
    if(!busy)before(signed?'Tick the box':'Add',...filling.missing());
    if(!busy&&differs&&!difference.checked)before('Tick the box',{message:'Confirm the different typed name',go:()=>goTo(difference)});
    if(!busy&&!pageReady)missing.push({message:'Wait for the page to display',go:()=>documentView.frame.scrollIntoView({block:'nearest'})});
    filling.busy(busy);
    if(datePending)missing.push({message:'Check the new printed date',go:()=>goTo(dateRetry.hidden?submit:dateRetry)});
    const message=missing.length?missing.map(each=>each.message).join('. ')+'.':'Ready to sign.';
    bar.show(missing[0]??{message:'Ready to sign',go:()=>goTo(submit)},!missing.length,busy);
    if(requirements.textContent!==message)requirements.textContent=message;
    // Keep focus on the action while a request is pending.
    submit.disabled=!busy&&missing.length>0;
    submit.setAttribute('aria-disabled',String(busy||finished||submit.disabled));
    for(const control of [decline,cancel,openDecline])control.setAttribute('aria-disabled',String(busy||finished));
  }
  function closeForm(clearDraft){
    if(clearDraft)writeTab(draftKey,null);else saveDraft();
    finished=true;
    window.removeEventListener('pagehide',saveDraft);window.removeEventListener('resize',interruptDrawing);
    documentView.dispose();bar.remove();document.documentElement.classList.remove('signing-page');
    void pdf.destroy();
  }
  async function reconcileAction(actionFeedback,confirmed){
    try{
      const result=await call('signingOutcome');
      if(outcomePresentation(result)){closeForm(true);showCurrent(result);copy(content);return;}
      clearOutcome();consent.checked=false;
      actionFeedback.textContent='The service reports that you have not signed yet. Check the agreement and try again.';actionFeedback.focus();
    }catch(error){closeForm(confirmed||error.code==='link_invalid');unavailableOutcome(error);}
  }
  async function refreshDate(){
    const previous=view.printedDate;datePending=true;dateRetry.hidden=true;
    try{
      const latest=await call('openSigning');
      if(latest.documentSha256!==view.documentSha256){feedback.textContent='The document has changed. Reload it before signing.';feedback.focus();return;}
      view=latest;differenceText.textContent=view.nameDifferenceStatement;dateLine.textContent='Printed signing date: '+view.printedDate+'.';
      for(const entry of dateEntries){const field=view.fields.find(f=>f.id===displayFields[entry.index].id);if(field){Object.assign(displayFields[entry.index],field);entry.item.textContent=entry.description+': '+field.text;}}
      documentView.overlay();datePending=false;
      feedback.textContent='The printed date changed from '+previous+' to '+view.printedDate+'. Check the new date and press Sign document again.';feedback.focus();
    }catch(error){
      if(error.code==='link_invalid'){await reconcileAction(feedback,false);return;}
      feedback.textContent=errorMessage(error.code)+' Check the new printed date before signing.';dateRetry.hidden=false;feedback.focus();
    }
  }
  function clearIssues(){for(const [node,control] of [[typedIssue,typed],[differenceIssue,difference],[imageIssue,canvas],[consentIssue,consent]]){node.textContent='';control.setAttribute('aria-invalid','false');}}
  function showIssues(error,actionFeedback){
    const issues=formIssues(error);if(!issues.length)return false;
    const targets=[['signature.typedName',typedIssue,typed],['signature.nameDifferenceAccepted',differenceIssue,difference],['signature.imagePng',imageIssue,canvas],['consent',consentIssue,consent]];
    for(const [path,node,control] of targets){const matches=issues.filter(issue=>issue.path.startsWith(path));if(matches.length){node.textContent=matches.map(issue=>issue.message).join('\n');control.setAttribute('aria-invalid','true');}}
    actionFeedback.textContent=issues.map(issue=>[signingIssueLabel(issue.path),issue.message].filter(Boolean).join(': ')).join('\n');actionFeedback.focus();
    // What was filled in stands above the signature, so the signer is taken there.
    filling.busy(false);filling.show(issues);return true;
  }
  function act(name,payload,actionFeedback){
    return run(async()=>{
      busy=true;clearIssues();update();actionFeedback.textContent='Sending…';
      if(name==='submitSignature'){
        try{if(!await filling.confirm()){consent.checked=false;busy=false;update();actionFeedback.textContent='Nothing was sent. Check what you filled in, as the document shows it now, and sign again.';actionFeedback.focus();return;}}
        catch(error){busy=false;update();if(error.code==='link_invalid'){await reconcileAction(actionFeedback,false);return;}actionFeedback.textContent='Nothing was sent. '+errorMessage(error.code);actionFeedback.focus();return;}
      }
      writeTab(pendingKey,name);
      try{await call(name,payload);writeTab(terminalKey,name);writeTab(uncertainKey,null);writeTab(pendingKey,null);writeTab(draftKey,null);await reconcileAction(actionFeedback,true);}
      catch(error){
        outcome.failure(name,error.code);
        writeTab(uncertainKey,outcome.snapshot());writeTab(pendingKey,null);
        if(error.code==='date_changed'){await refreshDate();return;}
        if(['link_invalid','connection','unknown','internal_error','unavailable','invalid_state'].includes(error.code)){await reconcileAction(actionFeedback,false);return;}
        if(name==='submitSignature'&&payload.signature.method==='typed'&&formIssues(error).some(issue=>issue.path==='signature.typedName'&&issue.message==='Type a name using supported letters without symbols, or draw your signature.')){
          showIssues(error,actionFeedback);method.value='drawn';displayMethod();consent.checked=false;difference.checked=false;saveDraft();
          drawingFeedback.textContent='Your typed name cannot be printed using the available letters. Draw your signature instead. Your typed name is still here if you switch back.';method.focus();return;
        }
        if(showIssues(error,actionFeedback))return;
        if(name==='submitSignature'&&payload.signature.method==='typed'&&error.code==='typed_name_differs'){
          forceDifference=true;difference.checked=false;actionFeedback.textContent='Confirm the different typed name before signing.';
        }else if(name==='submitSignature'&&payload.signature.method==='typed'&&error.code==='invalid_request'){
          actionFeedback.textContent='Your typed signature was refused. Type your name in Latin, Greek or Cyrillic letters, or choose to draw it.';
        }else if(name==='submitSignature'&&payload.signature.method==='drawn'&&error.code==='invalid_request'){
          actionFeedback.textContent='Your drawing could not be accepted. Clear it and draw again, or type your name instead.';
        }else actionFeedback.textContent=errorMessage(error.code);
        actionFeedback.focus();
      }finally{busy=false;if(!finished)update();}
    });
  }
  function displayMethod(){drawing.hidden=method.value!=='drawn';typedPanel.hidden=method.value!=='typed';}
  method.addEventListener('change',()=>{displayMethod();saveDraft();update();});
  typed.addEventListener('input',()=>{typedIssue.textContent='';typed.setAttribute('aria-invalid','false');forceDifference=false;difference.checked=false;saveDraft();update();});
  difference.addEventListener('change',update);
  consent.addEventListener('change',()=>{consentIssue.textContent='';consent.setAttribute('aria-invalid','false');update();});
  displayMethod();restoreDrawing();
  window.addEventListener('pagehide',saveDraft);
  // Nobody draws on the bar by mistake, and next to the button it has nothing more to say.
  bar.awayFor(canvas,'always');bar.awayFor(submit,'ready');
  update();await documentView.show(1);
}
