import { element,control,button,content,screen } from './dom.js';
import { verifiedDocument,viewer } from './document.js';
import { fitBox,boxMinimum,point,dragBox,errorMessage,singleAction,overlappingBoxes,freeBox,printableTime } from './logic.js';
import { readTab,writeTab } from './session.js';
import { placementIssues } from './form-issues.js';
import { boxName, boxTypes, closeBoxes, newAsk, onEveryPage, openBoxes, startSize } from './inputs.js';

/**
 * The private placing link opens this on its own. The office screens pass `key` (where the unsaved
 * boxes are kept), `active` (false once the person went elsewhere), `saved` (what to do next) and
 * `start` (a placement to begin with when no boxes are saved yet). `intro` is the first line on the screen.
 * In a template, a blank that gets filled in stands among the signers, marked with its text size as `blank`.
 */
export async function placement(call,{key=location.pathname,active=()=>true,saved,start,intro='Choose where each person will sign. Check the presented copy before sending.'}={}){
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
  const savedBoxes=value=>openBoxes(value.placement,box=>value.signers.find(p=>p.id===box.signerId)?.key);
  const restored=Array.isArray(draft?.fields)&&(draft.fingerprint===fingerprint||draft.pages===JSON.stringify(pages));
  const begin=!restored&&view.placement.mode!=='fields'&&start?.mode==='fields';
  // Each box of an input stands in `fields`, and `asks` has what it asks.
  let {fields,asks={}}=restored?draft:begin?openBoxes(start):savedBoxes(view);
  if(begin)element('p','The boxes you already placed are here. Add a signature box for everybody who has none, then save.',content);
  if(restored){revision=Number.isInteger(draft.revision)?draft.revision:-1;element('p','Your draft boxes were restored from this tab.',content);}
  let selected=null,ready=false,busy=false,finished=false,lastUse=Date.now();
  element('p','Press the line on the page where the box should stand, or choose Add box to this page. Drag a box to move it, and its corner to change its size.',content);
  const layout=element('div',undefined,content);layout.className='placing';
  const doc=viewer(layout,pdf,pages,()=>fields,(_,missing,rendered)=>{ready=rendered;refresh();},true);
  // What is needed for every box stays in sight: beside the document, or below it on a narrow screen.
  const panel=element('section',undefined,layout),editing=element('section',undefined,layout);panel.className='placing-tools';
  const filling=signers.some(p=>p.blank);
  element('h2',filling?'Boxes':'Signature boxes',panel);
  const choosing=element('div',undefined,panel);choosing.className='grid';
  const main=element('div',undefined,panel);main.className='actions';
  // Always there, so that nothing moves when a box is made.
  const last=element('div',undefined,panel);last.className='last-box';
  const added=element('p','No box is chosen.',last);added.setAttribute('role','status');
  element('h2','Change a box',editing);
  element('p','Names that the PDF font cannot print will be shown as character codes. Check the presented copy before sending.',editing);
  const signer=control(choosing,filling?'Who signs, or what is filled in':'Signer','select');
  function signerOptions(){signer.replaceChildren();for(const p of signers){const option=element('option',p.name,signer);option.value=p.key;}chosen();}
  const type=control(choosing,'Box type','select');
  for(const [value,label] of boxTypes){const option=element('option',label,type);option.value=value;}
  const blankOf=key=>signers.find(p=>p.key===key)?.blank;
  // A blank has only one kind of box.
  function chosen(){type.parentElement.hidden=Boolean(blankOf(signer.value));}
  signer.addEventListener('change',chosen);
  signerOptions();
  // How high the bar is depends on the letters, the names and the messages. What gets the focus keeps clear of it, and a bar that would take most of the screen stands still.
  function measure(){
    const height=panel.offsetHeight,still=height>window.innerHeight*2/3;
    layout.style.setProperty('--bar',(still?0:height)+'px');layout.classList.toggle('still',still);
  }
  const bar=new ResizeObserver(measure);bar.observe(panel);window.addEventListener('resize',measure);
  /** The part of the page that nothing covers. The bar below the document is in front of it on a narrow screen. */
  function inSight(box){
    const top=()=>{const tools=panel.getBoundingClientRect();return tools.left<doc.frame.getBoundingClientRect().right?tools.top:Infinity;};
    const seen=doc.visible(top());
    if(seen.width>=box.width&&seen.height>=box.height)return seen;
    doc.frame.scrollIntoView({block:'nearest'});
    const now=doc.visible(top());
    return now.width>=box.width&&now.height>=box.height?now:doc.visible();
  }
  /** With `at`, the box stands on the line that was pressed there, and a tick around it. */
  function addBox(event,at){
    // The second click of a double click belongs to the first.
    if(busy||conflict||!ready||fields.length>=200||event?.detail>1)return;
    confirmCoordinates();
    const page=doc.current;
    const size=blankOf(signer.value),kind=type.value.startsWith('ask:')?type.value.slice(4):null;
    const wanted={signer:signer.value,...(size?{type:'blank',width:200,height:Math.ceil(size*1.6)}:{type:!kind?type.value:kind==='checkbox'?kind:'answer',...startSize(type.value)}),page,x:0,y:0};
    const box=at?fitBox({...wanted,x:Math.round(at.x-wanted.width/2),y:Math.round(at.y-wanted.height/(wanted.type==='checkbox'?2:1))},pages[page-1]):freeBox(wanted,pages[page-1],fields,inSight(wanted));
    if(!box){feedback.textContent='No free visible space. Scroll or zoom out, resize a box, or choose another page.';feedback.focus();return;}
    if(kind&&!size){let n=Object.keys(asks).length;do{n++;}while(asks['ask'+n]);box.ask='ask'+n;asks[box.ask]=newAsk(kind);}
    serviceIssues=[];feedback.textContent='';fields.push(box);selected=box;refresh(true);
    added.textContent='Added: box '+fields.length+' for '+nameOf(box)+'.';
    if(box.ask)question.label.focus();else if(!at&&event?.detail===0)coordinates.x.focus();
  }
  const add=button('Add box to this page',main,event=>addBox(event));
  const list=control(editing,'Choose a box to edit','select');
  list.addEventListener('change',async()=>{
    const next=fields[Number(list.value)]??null;
    confirmCoordinates();
    selected=next;refresh(true);
    if(selected)await doc.show(selected.page);
  });
  const editor=element('div',undefined,editing),selection=element('p','',editor);
  // What a box asks. All boxes of the same answer share it.
  const asking=element('div',undefined,editor),question={};
  question.label=control(asking,'What do you ask? The signer sees this, for example: Which pets do you have?');question.label.maxLength=200;
  const details=element('div',undefined,asking);details.className='grid';
  question.symbol=control(details,'Sign in front of the amount, for example £');question.symbol.maxLength=5;
  question.maxLength=control(details,'Longest text, in letters','input','number');question.maxLength.min='1';question.maxLength.max='10000';
  question.size=control(details,'Size of the letters (6 to 24 points)','input','number');question.size.min='6';question.size.max='24';question.size.step='any';
  const requiredLabel=element('label',undefined,asking);question.required=element('input',undefined,requiredLabel);question.required.type='checkbox';
  const requiredText=element('span','',requiredLabel);
  const askOf=box=>box?.ask===undefined?undefined:asks[box.ask];
  function keepQuestion(){
    const ask=askOf(selected);if(!ask||busy||conflict)return;
    ask.label=question.label.value;ask.required=question.required.checked;
    for(const name of ['size','maxLength'])if(!question[name].parentElement.hidden&&Number.isFinite(question[name].valueAsNumber))ask[name]=question[name].valueAsNumber;
    if(ask.kind==='money'){if(question.symbol.value.trim())ask.symbol=question.symbol.value.trim();else delete ask.symbol;}
    serviceIssues=[];refresh();
  }
  for(const field of Object.values(question))field.addEventListener(field.type==='checkbox'?'change':'input',keepQuestion);
  function showQuestion(again){
    const ask=askOf(selected);asking.hidden=!ask;if(!ask)return;
    const shown={label:true,required:true,size:ask.kind!=='checkbox',maxLength:ask.kind==='text'||ask.kind==='lines',symbol:ask.kind==='money'};
    for(const [name,field] of Object.entries(question)){
      field.parentElement.hidden=!shown[name];field.disabled=busy||Boolean(conflict);
      if(name==='required')field.checked=ask.required;
      else if(again||document.activeElement!==field)field.value=ask[name]??(name==='maxLength'?(ask.kind==='text'?200:1000):'');
    }
    requiredText.textContent=ask.kind==='checkbox'?'Has to be ticked':'Has to be filled in';
  }
  const grid=element('div',undefined,editor);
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
  const tools=element('div',undefined,editor);tools.className='actions';
  const again=button('Same answer in another place',tools,()=>{
    if(busy||conflict||!ready||!selected||fields.length>=200)return;
    const page=doc.current,box=freeBox({...selected,page},pages[page-1],fields,inSight(selected));
    if(!box){feedback.textContent='No free visible space. Scroll or zoom out, resize a box, or choose another page.';feedback.focus();return;}
    serviceIssues=[];fields.push(box);selected=box;refresh(true);
  });
  const everywhere=button('Copy to every page',tools,()=>{
    if(busy||conflict||!selected)return;
    const {added:copies,skipped}=onEveryPage(selected,pages,fields,200);
    serviceIssues=[];fields.push(...copies);refresh(true);
    feedback.textContent=(copies.length?'Copied to '+copies.length+(copies.length===1?' page.':' pages.'):'Nothing was copied.')+(skipped.length?' Not on page '+skipped.join(', ')+', because another box stands there or it does not fit.':'');
  });
  const remove=button('Delete box',last,()=>{if(!busy&&selected){
    const {ask}=selected;serviceIssues=[];fields.splice(fields.indexOf(selected),1);selected=null;added.textContent='The box was deleted.';
    if(ask&&!fields.some(box=>box.ask===ask))delete asks[ask];
    refresh(true);add.focus();
  }});
  const overlap=element('p','',panel);overlap.setAttribute('role','status');
  const feedback=element('p','',panel);feedback.className='transcript';feedback.setAttribute('role','alert');feedback.tabIndex=-1;
  const comparison=element('section',undefined,content);comparison.hidden=true;
  const compareHeading=element('h2','Boxes changed in another window',comparison);compareHeading.tabIndex=-1;
  element('p','Compare both versions. Nothing will be overwritten until you choose.',comparison);
  const savedList=element('ul',undefined,comparison);element('h3','Saved boxes',comparison);comparison.append(savedList);
  const draftList=element('ul',undefined,comparison);element('h3','Your unsaved boxes',comparison);comparison.append(draftList);
  const choices=element('div',undefined,comparison);choices.className='actions';
  function showComparison(latest){
    conflict=latest;comparison.hidden=false;panel.inert=editing.inert=true;refresh(true);
    savedList.replaceChildren();draftList.replaceChildren();
    function describeList(parent,{fields:boxes,asks},people){
      if(!boxes.length)element('li','No placed boxes.',parent);
      for(const [i,box] of boxes.entries())element('li','Box '+(i+1)+', '+(people.find(p=>p.key===box.signer)?.name??box.signer)+' – '+boxName(box,asks)+' – page '+box.page+', left '+box.x+', top '+box.y+', width '+box.width+', height '+box.height+' points.',parent);
    }
    describeList(savedList,savedBoxes(latest),latest.signers);describeList(draftList,{fields,asks},signers);compareHeading.focus();
  }
  function chooseVersion(takeSaved){
    if(!conflict)return;const latest=conflict;conflict=null;comparison.hidden=true;panel.inert=editing.inert=false;
    revision=latest.revision;signers=latest.signers;fingerprint=JSON.stringify([pages,signers.map(p=>p.key)]);signerOptions();expiry(latest.expiresAt);
    if(takeSaved){({fields,asks}=savedBoxes(latest));selected=null;}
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
    const unasked=fields.find(box=>askOf(box)&&!askOf(box).label.trim());
    // The cursor moves at once and not after the page has loaded: by then somebody may be typing in another field.
    if(unasked){selected=unasked;refresh(true);question.label.focus();feedback.textContent='Say what you ask in box '+(fields.indexOf(unasked)+1)+', so the signer knows what to fill in.';await doc.show(unasked.page);return;}
    const closed=closeBoxes(fields,asks);
    serviceIssues=[];busy=true;refresh();feedback.textContent='Saving…';
    try{
      const result=await call('savePlacement',{revision,placement:closed.placement});
      expiry(result.expiresAt);
      finished=true;writeTab(draftKey,null);cleanup();
      if(saved){await pdf.destroy();await saved();return;}
      screen('Boxes saved','The signature boxes have been saved. The request is still a draft.');
      await pdf.destroy();
    }catch(error){
      if(error.code==='placement_changed'){
        try{showComparison(await call('openPlacement'));return;}catch(latestError){error=latestError;}
      }
      if(Array.isArray(error.issues))error={...error,issues:error.issues.map(issue=>({...issue,path:closed.at(String(issue.path))}))};
      serviceIssues=placementIssues(error,fields.map(box=>({...box,type:boxName(box,asks)})),signers);
      if(serviceIssues.length){
        feedback.textContent=serviceIssues.map(issue=>issue.message).join('\n');
        const first=serviceIssues.find(issue=>issue.index!==null);
        if(first){selected=fields[first.index];refresh(true);}
        feedback.focus();
        if(first)await doc.show(selected.page);
        return;
      }
      feedback.textContent=error.code==='connection'?'The connection was lost while saving boxes. They may have been saved. Your draft is still in this tab; '+(saved?'try again.':'retry or ask the sender.'):errorMessage(error.code)+(saved?' Your boxes are still in this tab.':' Your draft is still in this tab. Open a new placing link here to continue.');
      feedback.focus();
    }finally{busy=false;if(!finished&&active())refresh();}
  });
  const save=button('Save boxes',main,saveBoxes,true);
  // Commit on click, before a blur can shift the button by changing the feedback.
  save.addEventListener('pointerdown',event=>{if(event.button===0&&pendingCoordinates.size)event.preventDefault();});
  function nameOf(box){return signers.find(p=>p.key===box.signer)?.name??box.signer;}
  function description(box,index){return 'Box '+(index+1)+', '+nameOf(box)+' – '+boxName(box,asks)+' – page '+box.page;}
  function refresh(resetCoordinates=false){
    if(finished)return;
    if(resetCoordinates)pendingCoordinates.clear();
    lastUse=Date.now();writeTab(draftKey,{fingerprint,pages:JSON.stringify(pages),revision,fields,asks});
    // Keep the select element and its focus while updating its options.
    list.replaceChildren();
    const placeholder=element('option','Choose a box',list);placeholder.value='-1';
    fields.forEach((box,index)=>{const option=element('option',description(box,index),list);option.value=String(index);});
    list.value=String(fields.indexOf(selected));editor.hidden=!selected;showQuestion(resetCoordinates);
    remove.setAttribute('aria-disabled',String(!selected||busy));
    again.hidden=!askOf(selected);everywhere.hidden=pages.length<2||selected?.type==='signature';again.disabled=everywhere.disabled=busy||Boolean(conflict);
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
  function cleanup(){clearInterval(timer);bar.disconnect();window.removeEventListener('resize',measure);window.removeEventListener('pagehide',gone);document.removeEventListener('pointerdown',activity);document.removeEventListener('keydown',activity);doc.dispose();}
  window.addEventListener('pagehide',gone);
  let drag=null,pressed=null,made=-Infinity;
  const surface=doc.page;
  surface.addEventListener('pointerdown',event=>{
    // Where it was pressed, and not where the click ends: a field that loses the cursor can move the page in between.
    pressed=event.button===0&&event.isPrimary&&!event.target.closest('[data-box]')?{x:event.clientX,y:event.clientY,time:event.timeStamp,page:doc.current,at:point(event.clientX,event.clientY,surface.getBoundingClientRect(),pages[doc.current-1])}:null;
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
  // A click also comes after a box was moved. Only one that began and ended on an empty place makes a new box.
  surface.addEventListener('click',event=>{
    const start=pressed;pressed=null;
    // Two quick taps count as one press, like a double click.
    if(!start||start.page!==doc.current||start.time-made<500||Math.hypot(event.clientX-start.x,event.clientY-start.y)>=8)return;
    made=start.time;addBox(event,start.at);
  });
  for(const event of ['pointerup','pointercancel','lostpointercapture'])surface.addEventListener(event,()=>{drag=null;});
  refresh();await doc.show(1);if(restored&&revision!==view.revision){showComparison(view);refresh();}
  return {dispose(){if(finished)return;finished=true;cleanup();void pdf.destroy();}};
}
