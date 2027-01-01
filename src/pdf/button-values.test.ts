import { expect,it } from 'vitest';
import { PDFDocument,PDFName,PDFString,PDFBool } from 'pdf-lib';
import { engine } from './fixtures.js';
const n=PDFName.of;
type Button={state?:string;picture?:string;hidden?:boolean};
async function form(value:string|undefined,buttons:Button[],need:boolean,radio=false,string=false,push=false) {
  const pdf=await PDFDocument.create();
  const parent=pdf.context.obj({FT:'Btn',T:PDFString.of('Field'),Ff:push?65536:radio?32768:0});
  if(value!==undefined) parent.set(n('V'),string?PDFString.of(value):n(value));
  const parentRef=pdf.context.register(parent),kids=[];
  for(const button of buttons) {
    const page=pdf.addPage();
    const widget=pdf.context.obj({Type:'Annot',Subtype:'Widget',Rect:[10,10,30,30],Parent:parentRef,P:page.ref,F:button.hidden?2:4});
    if(button.state!==undefined) widget.set(n('AS'),n(button.state));
    if(button.picture!==undefined) {
      const ap=pdf.context.register(pdf.context.flateStream(button.picture,{Type:'XObject',Subtype:'Form',BBox:[0,0,20,20]}));
      const normal=pdf.context.obj({});
      normal.set(n(button.state??'Yes'),ap);
      widget.set(n('AP'),pdf.context.obj({N:normal}));
    }
    const ref=pdf.context.register(widget);kids.push(ref);page.node.addAnnot(ref);
  }
  parent.set(n('Kids'),pdf.context.obj(kids));
  pdf.catalog.set(n('AcroForm'),pdf.context.obj({Fields:[parentRef],NeedAppearances:need?PDFBool.True:PDFBool.False}));
  return pdf.save({updateFieldAppearances:false});
}
const mark='0 0 10 10 re f';
it.each([false,true])('refuses a checkbox with V Yes and AS Off, NeedAppearances=%s',async need=>{
  await expect(engine.inspect(await form('Yes',[{state:'Off'}],need))).rejects.toMatchObject({code:'document_incomplete_appearance'});
},20000);
it.each([false,true])('refuses a checkbox with V Yes and no AS, NeedAppearances=%s',async need=>{
  await expect(engine.inspect(await form('Yes',[{}],need))).rejects.toMatchObject({code:'document_incomplete_appearance'});
},20000);
it.each([false,true])('refuses a radio group whose value matches no state, NeedAppearances=%s',async need=>{
  await expect(engine.inspect(await form('Yes',[{state:'Off'},{}],need,true))).rejects.toMatchObject({code:'document_incomplete_appearance'});
},20000);
it.each([false,true])('refuses a radio group whose matching button has no picture, NeedAppearances=%s',async need=>{
  await expect(engine.inspect(await form('Yes',[{state:'Off'},{state:'Yes'}],need,true))).rejects.toMatchObject({code:'document_incomplete_appearance'});
},20000);
it.each([undefined,'Off','Other'])('refuses a chosen state contradicting value %s',async value=>{
  await expect(engine.inspect(await form(value,[{state:'Yes',picture:mark}],false))).rejects.toMatchObject({code:'document_incomplete_appearance'});
},20000);
it('accepts matching string values and several matching states on different pages',async()=>{
  await expect(engine.inspect(await form('Yes',[{state:'Yes',picture:mark},{state:'Off'},{state:'Yes',picture:mark}],false,true,true))).resolves.toMatchObject({pages:expect.any(Array)});
},20000);
it('accepts a value when all its widgets are hidden',async()=>{
  await expect(engine.inspect(await form('Yes',[{state:'Off',hidden:true}, {hidden:true}],true,true))).resolves.toMatchObject({pages:expect.any(Array)});
},20000);
it('accepts a push button without a value',async()=>{
  await expect(engine.inspect(await form(undefined,[{state:'Normal',picture:mark}],true,false,false,true))).resolves.toMatchObject({pages:expect.any(Array)});
},20000);
it.each([false,true])('refuses a matching button with a blank picture, NeedAppearances=%s',async need=>{
  await expect(engine.inspect(await form('Yes',[{state:'Off'},{state:'Yes',picture:'/Tx BMC EMC'}],need,true))).rejects.toMatchObject({code:'document_incomplete_appearance'});
},20000);
it('refuses when only a hidden button matches a visible group value',async()=>{
  await expect(engine.inspect(await form('Yes',[{state:'Yes',picture:mark,hidden:true},{state:'Off'}],false,true))).rejects.toMatchObject({code:'document_incomplete_appearance'});
},20000);

it.each([false,true])('accepts unchosen name Off for radio=%s',async radio=>{
  await expect(engine.inspect(await form('Off',[{state:'Off'},{}],true,radio))).resolves.toMatchObject({pages:expect.any(Array)});
},20000);
it.each([false,true])('refuses a string Off without a matching chosen appearance for radio=%s',async radio=>{
  await expect(engine.inspect(await form('Off',[{state:'Off'},{}],true,radio,true))).rejects.toMatchObject({code:'document_incomplete_appearance'});
},20000);
