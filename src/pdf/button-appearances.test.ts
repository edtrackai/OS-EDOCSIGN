import { expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { engine } from './fixtures.js';
const n=PDFName.of;
async function buttons(count:number,radio:boolean,chosen:boolean,picture:boolean) {
  const pdf=await PDFDocument.create(),page=pdf.addPage();
  const parent=pdf.context.obj({FT:'Btn',Ff:radio?32768:0,T:PDFString.of('Buttons'),V:chosen?'Yes':'Off'});
  const parentRef=pdf.context.register(parent),kids=[];
  const ap=pdf.context.register(pdf.context.flateStream('0 0 10 10 re f',{Type:'XObject',Subtype:'Form',BBox:[0,0,10,10]}));
  for(let i=0;i<count;i++) {
    const selected=chosen&&i===0;
    const widget=pdf.context.obj({Type:'Annot',Subtype:'Widget',Rect:[10+i*20,10,20+i*20,20],Parent:parentRef,P:page.ref});
    if(selected||i%2===0)widget.set(n('AS'),n(selected?'Yes':'Off'));
    if(selected&&picture)widget.set(n('AP'),pdf.context.obj({N:{Yes:ap}}));
    const ref=pdf.context.register(widget);kids.push(ref);page.node.addAnnot(ref);
  }
  parent.set(n('Kids'),pdf.context.obj(kids));
  pdf.catalog.set(n('AcroForm'),pdf.context.obj({Fields:[parentRef]}));
  return pdf.save({updateFieldAppearances:false});
}
it.each([2,3])('accepts %s radio buttons with one selected and no Off appearance',async count=>{
  await expect(engine.inspect(await buttons(count,true,true,true))).resolves.toMatchObject({pages:expect.any(Array)});
},20000);
it.each([false,true])('accepts a checkbox with selected=%s',async chosen=>{
  await expect(engine.inspect(await buttons(1,false,chosen,true))).resolves.toMatchObject({pages:expect.any(Array)});
},20000);
it.each([false,true])('refuses a chosen button without an appearance, radio=%s',async radio=>{
  await expect(engine.inspect(await buttons(radio?2:1,radio,true,false))).rejects.toMatchObject({code:'document_incomplete_appearance'});
},20000);

it('accepts a checked button whose mark is a subset-font glyph',async()=>{
  const {readFile}=await import('node:fs/promises');
  const {default:fontkit}=await import('@pdf-lib/fontkit');
  const pdf=await PDFDocument.create(),page=pdf.addPage();pdf.registerFontkit(fontkit);
  const font=await pdf.embedFont(await readFile(new URL('./DejaVuSans.ttf',import.meta.url)),{subset:true});
  const encoded=font.encodeText('X');
  const ap=pdf.context.register(pdf.context.flateStream(`BT /F 10 Tf ${encoded} Tj ET`,{Type:'XObject',Subtype:'Form',BBox:[0,0,20,20],Resources:{Font:{F:font.ref}}}));
  const widget=pdf.context.register(pdf.context.obj({Type:'Annot',Subtype:'Widget',FT:'Btn',T:PDFString.of('Check'),V:'Yes',AS:'Yes',Rect:[10,10,30,30],P:page.ref,AP:{N:{Yes:ap}}}));
  page.node.addAnnot(widget);pdf.catalog.set(n('AcroForm'),pdf.context.obj({Fields:[widget]}));
  await expect(engine.inspect(await pdf.save({updateFieldAppearances:false}))).resolves.toMatchObject({pages:expect.any(Array)});
},15000);
