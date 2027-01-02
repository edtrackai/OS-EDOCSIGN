import { element,control,button,content,screen } from './dom.js';
import { verifiedDocument,viewer } from './document.js';
import { fitBox,boxMinimum,point,dragBox,errorMessage,singleAction,overlappingBoxes,freeBox,printableTime } from './logic.js';
import { readTab,writeTab } from './session.js';
import { placementIssues } from './form-issues.js';

/**
 * The private placing link opens this on its own. The office screens pass `key` (where the unsaved
 * boxes are kept), `active` (false once the person went elsewhere), `saved` (what to do next) and
 * `start` (boxes to begin with when none are saved yet). `intro` is the first line on the screen.
 * In a template, a blank that gets filled in stands among the signers, marked with its text size as `blank`.
 */
export async function placement(call,{key=location.pathname,active=()=>true,saved,start=[],intro='Choose where each person will sign. Check the presented copy before sending.'}={}){
  const view=await call('openPlacement'),{pages}=view;
  let signers=view.signers,revision=view.revision,conflict=null;
  // PlacementView intentionally carries no document hash. Signing verifies the
  // exact presented bytes against its own view's hash.
  const pdf=await verifiedDocument(await call('readPlacementDocument'));
  if(pdf.numPages!==pages.length){await pdf.destroy();throw {code:'hash'};}
  if(!active())return {dispose:()=>pdf.destroy()};
  screen(view.title,intro);
  const deadline=element('p','',content);deadline.setAttribute('role','status');
  function expiry(instant){if(!saved)deadline.textContent='Placing link ends '+printableTime(instant)+'. It is extended while you use this page, up to 12 hours.';}
  expiry(view.expiresAt);
  const draftKey='placement:'+key;
  let fingerprint=JSON.stringify([pages,signers.map(p=>p.key)]);
  const draft=readTab(draftKey);
  function savedFields(value){return value.placement.mode==='fields'?value.placement.fields.map(({signerId,id,...box})=>({...box,signer:value.signers.find(p=>p.id===signerId)?.key})):[];}
  const restored=Array.isArray(draft?.fields)&&(draft.fingerprint===fingerprint||draft.pages===JSON.stringify(pages));
  const begin=!restored&&view.placement.mode!=='fields'&&start.length>0;
  const fields=restored?draft.fields:begin?start:savedFields(view);
  if(begin)element('p','The boxes you already placed are here. Add a signature box for everybody who has none, then save.',content);
  if(restored){revision=Number.isInteger(draft.revision)?draft.revision:-1;element('p','Your draft boxes were restored from this tab.',content);}
  let selected=null,ready=false,busy=false,finished=false,lastUse=Date.now();
  const doc=viewer(content,pdf,pages,()=>fields,(_,missing,rendered)=>{ready=rendered;refresh();},true);
  const panel=element('section',undefined,content);
  const filling=signers.some(p=>p.blank);
  element('h2',filling?'Boxes':'Signature boxes',panel);
  element('p','Drag a box or its corner, or edit its point values below. Scroll outside boxes.',panel);
  element('p','Names that the PDF font cannot print will be shown as character codes. Check the presented copy before sending.',panel);
  const signer=control(panel,filling?'Who signs, or what is filled in':'Signer','select');
  function signerOptions(){signer.replaceChildren();for(const p of signers){const option=element('option',p.name,signer);option.value=p.key;}chosen();}
  const type=control(panel,'Box type','select');
  for(const value of ['signature','name','date']){const option=element('option',value,type);option.value=value;}
  const blankOf=key=>signers.find(p=>p.key===key)?.blank;
  // A blank has only one kind of box.
  function chosen(){type.parentElement.hidden=Boolean(blankOf(signer.value));}
  signer.addEventListener('change',chosen);
  signerOptions();
  const add=button('Add box to this page',panel,event=>{
    if(busy||conflict||!ready||fields.length>=200)return;
    confirmCoordinates();
    const page=doc.current;
    const size=blankOf(signer.value);
    const box=freeBox({signer:signer.value,...(size?{type:'blank',width:200,height:Math.ceil(size*1.6)}:{type:type.value,width:120,height:36}),page,x:12,y:12},pages[page-1],fields,doc.visible());
    if(!box){feedback.textContent='No free visible space. Scroll or zoom out, resize a box, or choose another page.';feedback.focus();return;}
    serviceIssues=[];fields.push(box);selected=box;refresh(true);
    if(event?.detail===0)coordinates.x.focus();
  });
  const list=control(panel,'Choose a box to edit','select');
  list.addEventListener('change',async()=>{
    const next=fields[Number(list.value)]??null;
    confirmCoordinates();
    selected=next;refresh(true);
    if(selected)await doc.show(selected.page);
  });
  const editor=element('div',undefined,panel),selection=element('p','',editor),grid=element('div',undefined,editor);
  grid.className='grid';
  const fieldIssue=element('p','',editor);fieldIssue.id='placement-field-issue';fieldIssue.setAttribute('role','status');
  let serviceIssues=[];
  const coordinates={},pendingCoordinates=new Set();
  for(const [key,label] of [['x','Left'],['y','Top'],['width','Width'],['height','Height']]){
    const input=control(grid,label+' (points)','input','number');input.step='any';input.min='0';input.setAttribute('aria-describedby',fieldIssue.id);coordinates[key]=input;
    input.addEventListener('input',()=>pendingCoordinates.add(key));
    input.addEventListener('change',confirmCoordinates);
  }
  function confirmCoordinates(){
    if(!pendingCoordinates.size)return true;
    if(busy||conflict||!selected){refresh(true);return false;}
    const edited={...selected};
    for(const key of pendingCoordinates){
      const value=coordinates[key].valueAsNumber;
      if(!Number.isFinite(value)){
        refresh(true);feedback.textContent='Enter a valid number. The box has not changed.';return false;
      }
      edited[key]=value;
    }
    const fitted=fitBox(edited,pages[selected.page-1]);
    const adjusted=Object.keys(coordinates).some(key=>fitted[key]!==edited[key]);
    serviceIssues=[];Object.assign(selected,fitted);refresh(true);
    feedback.textContent=adjusted?'The box was adjusted to fit the page and allowed sizes. Check the values.':'';
    return !adjusted;
  }
  button('Delete box',editor,()=>{if(!busy&&selected){serviceIssues=[];fields.splice(fields.indexOf(selected),1);selected=null;refresh(true);list.focus();}});
  const overlap=element('p','',panel);overlap.setAttribute('role','status');
  const feedback=element('p','',panel);feedback.className='transcript';feedback.setAttribute('role','alert');feedback.tabIndex=-1;
  const comparison=element('section',undefined,content);comparison.hidden=true;
  const compareHeading=element('h2','Boxes changed in another window',comparison);compareHeading.tabIndex=-1;
  element('p','Compare both versions. Nothing will be overwritten until you choose.',comparison);
  const savedList=element('ul',undefined,comparison);element('h3','Saved boxes',comparison);comparison.append(savedList);
  const draftList=element('ul',undefined,comparison);element('h3','Your unsaved boxes',comparison);comparison.append(draftList);
  const choices=element('div',undefined,comparison);choices.className='actions';
  function showComparison(latest){
    conflict=latest;comparison.hidden=false;panel.inert=true;refresh(true);
    savedList.replaceChildren();draftList.replaceChildren();
    function describeList(parent,boxes,people){
      if(!boxes.length)element('li','No placed boxes.',parent);
      for(const [i,box] of boxes.entries())element('li','Box '+(i+1)+', '+(people.find(p=>p.key===box.signer)?.name??box.signer)+' – '+box.type+' – page '+box.page+', left '+box.x+', top '+box.y+', width '+box.width+', height '+box.height+' points.',parent);
    }
    describeList(savedList,savedFields(latest),latest.signers);describeList(draftList,fields,signers);compareHeading.focus();
  }
  function chooseVersion(takeSaved){
    if(!conflict)return;const latest=conflict;conflict=null;comparison.hidden=true;panel.inert=false;
    revision=latest.revision;signers=latest.signers;fingerprint=JSON.stringify([pages,signers.map(p=>p.key)]);signerOptions();expiry(latest.expiresAt);
    if(takeSaved){fields.splice(0,fields.length,...savedFields(latest));selected=null;}
    refresh(true);save.focus();if(!takeSaved)void saveBoxes();
  }
  button('Take the saved boxes',choices,()=>chooseVersion(true));
  button('Keep mine and save over the new revision',choices,()=>chooseVersion(false),true);
  const run=singleAction();
  const saveBoxes=()=>run(async()=>{
    if(busy||conflict)return;
    if(!confirmCoordinates()){feedback.focus();return;}
    if(save.disabled)return;
    save.focus();
    const missing=signers.filter(p=>!fields.some(box=>box.signer===p.key&&(p.blank||box.type==='signature')));
    if(missing.length){feedback.textContent=(missing.some(p=>p.blank)?'Add a box for ':'Add a signature box for ')+missing.map(p=>p.name).join(', ')+'.';feedback.focus();return;}
    serviceIssues=[];busy=true;refresh();feedback.textContent='Saving…';
    try{
      const result=await call('savePlacement',{revision,placement:{mode:'fields',fields}});
      expiry(result.expiresAt);
      finished=true;writeTab(draftKey,null);cleanup();
      if(saved){await pdf.destroy();await saved();return;}
      screen('Boxes saved','The signature boxes have been saved. The request is still a draft.');
      await pdf.destroy();
    }catch(error){
      if(error.code==='placement_changed'){
        try{showComparison(await call('openPlacement'));return;}catch(latestError){error=latestError;}
      }
      serviceIssues=placementIssues(error,fields,signers);
      if(serviceIssues.length){
        feedback.textContent=serviceIssues.map(issue=>issue.message).join('\n');
        const first=serviceIssues.find(issue=>issue.index!==null);
        if(first){selected=fields[first.index];refresh(true);await doc.show(selected.page);}
        feedback.focus();return;
      }
      feedback.textContent=error.code==='connection'?'The connection was lost while saving boxes. They may have been saved. Your draft is still in this tab; '+(saved?'try again.':'retry or ask the sender.'):errorMessage(error.code)+(saved?' Your boxes are still in this tab.':' Your draft is still in this tab. Open a new placing link here to continue.');
      feedback.focus();
    }finally{busy=false;if(!finished&&active())refresh();}
  });
  const save=button('Save boxes',panel,saveBoxes,true);
  // Commit on click, before a blur can shift the button by changing the feedback.
  save.addEventListener('pointerdown',event=>{if(event.button===0&&pendingCoordinates.size)event.preventDefault();});
  function description(box,index){return 'Box '+(index+1)+', '+(signers.find(p=>p.key===box.signer)?.name??box.signer)+' – '+box.type+' – page '+box.page;}
  function refresh(resetCoordinates=false){
    if(finished)return;
    if(resetCoordinates)pendingCoordinates.clear();
    lastUse=Date.now();writeTab(draftKey,{fingerprint,pages:JSON.stringify(pages),revision,fields});
    // Keep the select element and its focus while updating its options.
    list.replaceChildren();
    const placeholder=element('option','Choose a box',list);placeholder.value='-1';
    fields.forEach((box,index)=>{const option=element('option',description(box,index),list);option.value=String(index);});
    list.value=String(fields.indexOf(selected));editor.hidden=!selected;
    selection.textContent=selected?description(selected,fields.indexOf(selected)):'';
    if(selected){
      const minimum=boxMinimum(selected.type);
      for(const key of Object.keys(coordinates)){
        const input=coordinates[key];
        if(!pendingCoordinates.has(key))input.value=selected[key];
        input.min=String(minimum[key]??0);input.disabled=busy||Boolean(conflict);
      }
    }
    const selectedIssues=serviceIssues.filter(issue=>issue.index===fields.indexOf(selected));
    fieldIssue.textContent=selectedIssues.map(issue=>issue.message).join('\n');
    for(const [key,input] of Object.entries(coordinates))input.setAttribute('aria-invalid',String(selectedIssues.some(issue=>issue.control===key)));
    add.disabled=!ready||busy||fields.length>=200;
    const collision=overlappingBoxes(fields);
    const undersized=fields.findIndex(box=>{const minimum=boxMinimum(box.type);return box.width<minimum.width||box.height<minimum.height;});
    overlap.textContent=undersized>=0?description(fields[undersized],undersized)+' must be at least '+boxMinimum(fields[undersized].type).width+' by '+boxMinimum(fields[undersized].type).height+' points. This box is too small. Enlarge or delete it before saving.':collision?description(fields[collision[0]],collision[0])+' overlaps '+description(fields[collision[1]],collision[1])+'. Move or resize them before saving.':'';
    save.disabled=!busy&&(!ready||pdf.incomplete||Boolean(collision)||undersized>=0||Boolean(conflict));
    save.setAttribute('aria-disabled',String(busy||save.disabled));doc.select(selected);
  }
  let keeping=false;
  async function keep(){
    if(finished||busy||keeping||document.hidden||Date.now()-lastUse>15*60*1000)return;
    keeping=true;
    try{expiry((await call('keepPlacement')).expiresAt);}
    catch(error){feedback.textContent=errorMessage(error.code)+' Your draft is still in this tab.';}
    finally{keeping=false;}
  }
  const timer=setInterval(keep,5*60*1000);
  function activity(){lastUse=Date.now();}
  document.addEventListener('pointerdown',activity);document.addEventListener('keydown',activity);
  function gone(){if(!finished)confirmCoordinates();cleanup();}
  function cleanup(){clearInterval(timer);window.removeEventListener('pagehide',gone);document.removeEventListener('pointerdown',activity);document.removeEventListener('keydown',activity);doc.dispose();}
  window.addEventListener('pagehide',gone);
  let drag=null;
  const surface=doc.page;
  surface.addEventListener('pointerdown',event=>{
    if(drag||busy||conflict||!ready||event.button!==0)return;
    const target=event.target.closest('[data-box]'),found=target&&fields[Number(target.dataset.box)];
    if(!found)return;
    confirmCoordinates();
    const page=doc.current,p=point(event.clientX,event.clientY,surface.getBoundingClientRect(),pages[page-1]);
    selected=found;drag={pointer:event.pointerId,start:p,target:found,box:{...found},mode:event.target.closest('.resize-handle')?'resize':'move'};
    surface.setPointerCapture(event.pointerId);refresh(true);
  });
  surface.addEventListener('pointermove',event=>{
    if(!drag||drag.pointer!==event.pointerId||selected!==drag.target||busy||conflict||!ready)return;
    const page=pages[selected.page-1],p=point(event.clientX,event.clientY,surface.getBoundingClientRect(),page);
    Object.assign(selected,dragBox(drag.box,page,{x:p.x-drag.start.x,y:p.y-drag.start.y},drag.mode));refresh(true);
  });
  for(const event of ['pointerup','pointercancel','lostpointercapture'])surface.addEventListener(event,()=>{drag=null;});
  refresh();await doc.show(1);if(restored&&revision!==view.revision){showComparison(view);refresh();}
  return {dispose(){if(finished)return;finished=true;cleanup();void pdf.destroy();}};
}
