import { expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFString, PDFHexString, PDFDict, StandardFonts, TextAlignment, degrees } from 'pdf-lib';
import { engine } from './fixtures.js';
const n=PDFName.of;
const accept=async(pdf:PDFDocument)=>expect(engine.inspect(await pdf.save({updateFieldAppearances:false}))).resolves.toMatchObject({pages:expect.any(Array)});
const refuse=async(pdf:PDFDocument)=>expect(engine.inspect(await pdf.save({updateFieldAppearances:false}))).rejects.toMatchObject({code:'document_incomplete_appearance'});

async function list(selected:string[], drawn?:string[], exportLabel=false) {
  const pdf=await PDFDocument.create(), page=pdf.addPage(), form=pdf.getForm(), field=form.createOptionList('Plan');
  field.addOptions(drawn??['Monthly','Quarterly','Annually']);
  field.addToPage(page,{x:10,y:10,width:180,height:100});
  if(selected.length>1)field.enableMultiselect();
  const marked=selected.filter(value=>!drawn||drawn.includes(value));
  if(marked.length)field.select(marked);
  form.updateFieldAppearances();
  if(drawn!==undefined||exportLabel){
    field.acroField.dict.set(n('Opt'),pdf.context.obj(exportLabel?[[PDFString.of('M'),PDFString.of('Monthly')],PDFString.of('Quarterly'),PDFString.of('Annually')]:['Monthly','Quarterly','Annually'].map(PDFString.of)));
    if(selected.length)field.acroField.dict.set(n('V'),PDFHexString.fromText(exportLabel?'M':selected[0]!));
  }
  return {pdf,field};
}
it('accepts a selected option with other options in the list appearance',async()=>accept((await list(['Monthly'])).pdf));
it('accepts several selected labels',async()=>accept((await list(['Monthly','Annually'])).pdf));
it('accepts an export value with a different displayed label',async()=>accept((await list(['Monthly'],undefined,true)).pdf));
it('refuses a selected label missing from the drawn list',async()=>refuse((await list(['Monthly'],['Quarterly','Annually'])).pdf));
it('refuses foreign text in a drawn list',async()=>refuse((await list(['Monthly'],['Monthly','Foreign'])).pdf));
it('refuses a selection that does not exist',async()=>refuse((await list(['Missing'],['Monthly','Quarterly'])).pdf));
it('refuses indices disagreeing with the selected values',async()=>{
  const {pdf,field}=await list(['Monthly','Annually']);
  field.acroField.dict.set(n('I'),pdf.context.obj([0,1]));await refuse(pdf);
});
it('accepts an unselected list displaying available options',async()=>accept((await list([])).pdf));
it('accepts a scrolled list displaying the selected option alone',async()=>accept((await list(['Monthly'],['Monthly'])).pdf));

// The colour behind a line is the only sign of the selection in the picture.
async function stale(drawn:string[],stored:string[]) {
  const {pdf,field}=await list(drawn);
  if(stored.length>1)field.enableMultiselect();
  field.acroField.dict.delete(n('I'));
  if(stored.length)field.acroField.dict.set(n('V'),stored.length===1?PDFHexString.fromText(stored[0]!):pdf.context.obj(stored.map(value=>PDFHexString.fromText(value))));
  else field.acroField.dict.delete(n('V'));
  return pdf;
}
it.each([
  [['Monthly'],['Annually']],[['Monthly'],['Monthly','Annually']],[['Monthly','Annually'],['Monthly']],
  [['Monthly','Quarterly'],['Monthly','Annually']],[[],['Monthly']],[['Monthly'],[]],
])('refuses a list marking %j while %j is stored',async(drawn,stored)=>refuse(await stale(drawn,stored)));
it.each([[['Quarterly'],['Quarterly']],[['Monthly','Quarterly','Annually'],['Annually','Monthly','Quarterly']],[[],[]]])('accepts a list marking %j while %j is stored',async(drawn,stored)=>accept(await stale(drawn,stored)));

const body=(y:number,label:string)=>`BT /F 12 Tf 1 0 0 1 4 ${y} Tm (${label}) Tj ET `;
async function drawnList(operators:string,selected:string,options=['One','Two']) {
  const pdf=await PDFDocument.create(),page=pdf.addPage(),font=await pdf.embedFont(StandardFonts.Helvetica);
  const ap=pdf.context.register(pdf.context.flateStream(operators,{Type:'XObject',Subtype:'Form',BBox:[0,0,80,40],Resources:{Font:{F:font.ref},ExtGState:{G:{ca:0}}}} as never));
  const field=pdf.context.register(pdf.context.obj({Type:'Annot',Subtype:'Widget',FT:'Ch',T:PDFString.of('Plan'),V:PDFString.of(selected),Opt:options.map(value=>PDFString.of(value)),Rect:[10,10,90,50],AP:{N:ap},P:page.ref}));
  page.node.addAnnot(field);pdf.catalog.set(n('AcroForm'),pdf.context.obj({Fields:[field]}));return pdf;
}
const two=body(24,'One')+body(6,'Two');
it.each([
  ['a selection colour','.6 .75 .85 rg 0 20 80 18 re f 0 g '+two],
  ['a background and a selection colour','1 1 .8 rg 0 0 80 40 re f .6 .75 .85 rg 0 20 80 18 re f 0 g '+two],
  ['several areas in one path','.6 .75 .85 rg 0 20 40 18 re 40 20 40 18 re f 0 g '+two],
  ['an outline','.5 G 0 20 80 18 re S 0 g '+two],
  ['an outline that is also a part of the clip','2 1 76 38 re W BT /F 12 Tf 4 24 Td (One) Tj 1 20 78 18 re .5 G s 0 -18 Td (Two) Tj ET'],
  ['an outline inside a border','0 G 0 0 80 40 re S .5 G 1 20 78 18 re s 0 g '+two],
  ['a selection colour inside a frame drawn later','.6 .75 .85 rg 0 20 80 18 re f 0 0 1 rg 0 0 80 40 re 1 1 78 38 re f* 0 g '+two],
  ['a turned list','q 0 .5 -1 0 40 0 cm .6 .75 .85 rg 0 20 80 18 re f 0 g '+two+'Q'],
])('accepts the marked line of %s',async(_,operators)=>accept(await drawnList(operators,'One')));
it.each([
  ['the other line','.6 .75 .85 rg 0 2 80 18 re f 0 g '+two],
  ['no line','0 g '+two],
  ['a colour that cannot be seen','1 g 0 20 80 18 re f 0 g '+two],
  ['the same colour as the background','.6 .75 .85 rg 0 0 80 40 re f 0 20 80 18 re f 0 g '+two],
  ['a transparent area','/G gs .6 .75 .85 rg 0 20 80 18 re f 0 g '+two],
  ['the other line by an outline that is also a part of the clip','2 1 76 38 re W BT /F 12 Tf 4 24 Td (One) Tj 1 2 78 18 re .5 G s 0 -18 Td (Two) Tj ET'],
  ['a second line in a smaller part of the clip','.6 .75 .85 rg 0 20 80 18 re f 0 20 80 20 re 0 0 80 19 re W n .6 .75 .85 rg 0 2 80 17 re f 0 g '+two],
  ['the other line by an outline','.5 G 0 2 80 18 re S 0 g '+two],
  ['a second line by an outline','.6 .75 .85 rg 0 20 80 18 re f .5 G 0 2 80 17 re S 0 g '+two],
  ['a second line by a thick stroke','.6 .75 .85 rg 0 20 80 18 re f .6 .75 .85 RG 18 w 0 11 m 80 11 l S 0 g '+two],
  ['a second line by an area drawn later','.6 .75 .85 rg 0 20 80 18 re f 0 g '+two+'.6 .75 .85 rg 0 2 80 17 re f'],
  ['an area beside the text','.6 .75 .85 rg 70 20 10 18 re f 0 g '+two],
  ['both lines','.6 .75 .85 rg 0 20 80 18 re f 0 2 80 17 re f 0 g '+two],
  ['a further line by another shape','.6 .75 .85 rg 0 20 80 18 re f 0 2 m 80 2 l 78 19 l 0 19 l h f 0 g '+two],
  ['an area outside the clip','q 0 0 1 1 re W n .6 .75 .85 rg 0 20 80 18 re f Q 0 g '+two],
])('refuses a list marking %s',async(_,operators)=>refuse(await drawnList(operators,'One')));
it('refuses an unrealistic number of lines and areas quickly',async()=>{
  const lines=Array.from({length:60},(_,i)=>body(1+i*.6,'One')).join(''),started=Date.now();
  await refuse(await drawnList('.6 .75 .85 rg '+'0 0 80 40 re f '.repeat(20000)+'0 g '+lines,'One'));
  expect(Date.now()-started).toBeLessThan(8000);
});
it('refuses a selected label cut off at the right',async()=>{
  const label='Monthly in advance';
  await refuse(await drawnList('.6 .75 .85 rg 0 20 80 18 re f 0 g '+body(24,label)+body(6,'Two'),label,[label,'Two']));
});
it('accepts an unselected label cut off at the right',async()=>accept(await drawnList('.6 .75 .85 rg 0 2 80 18 re f 0 g '+body(24,'Monthly in advance')+body(6,'Two'),'Two',['Monthly in advance','Two'])));

const address='123 Example Street, Suite 456, Sample City';
async function text(value:string,width:number,height:number,alignment=TextAlignment.Left,multiline=false,need=true,turn=0) {
  const pdf=await PDFDocument.create(),page=pdf.addPage([1000,1000]),form=pdf.getForm(),field=form.createTextField('Address');
  if(multiline) field.enableMultiline();
  field.setAlignment(alignment);field.addToPage(page,{x:400,y:400,width,height,rotate:degrees(turn),font:await pdf.embedFont(StandardFonts.Helvetica)});
  field.setFontSize(14);field.setText(value);form.updateFieldAppearances();
  form.acroForm.dict.set(n('NeedAppearances'),pdf.context.obj(need));return pdf;
}
it('accepts text fitting with NeedAppearances true',async()=>accept(await text(address,340,30)));
it('refuses text cut off at the right',async()=>refuse(await text(address,95,30)));
it('refuses text cut off at the left in a right-aligned field',async()=>refuse(await text(address,95,30,TextAlignment.Right)));
it('refuses text cut off below in a multiline field',async()=>refuse(await text('First line\nSecond line\nThird line',160,27,TextAlignment.Left,true)));
it('accepts multiline text fitting with NeedAppearances true',async()=>accept(await text('First line\nSecond line\nThird line',160,80,TextAlignment.Left,true)));
it('refuses text clipped by a simple inner rectangle',async()=>{
  const pdf=await text(address,340,30),widget=pdf.getPage(0).node.Annots()!.lookup(0,PDFDict),ap=widget.lookup(n('AP'),PDFDict);
  const font=await pdf.embedFont(StandardFonts.Helvetica);
  ap.set(n('N'),pdf.context.register(pdf.context.flateStream(`q 0 0 95 30 re W n BT /F 14 Tf 2 8 Td (${address}) Tj ET Q`,{Type:'XObject',Subtype:'Form',BBox:[0,0,340,30],Resources:{Font:{F:font.ref}}})));
  await refuse(pdf);
});
for(const turn of [0,90,180,270]) for(const need of [false,true]) {
  it(`accepts text fitting in a field turned by ${turn} degrees, NeedAppearances ${need}`,async()=>accept(await text(address,340,30,TextAlignment.Left,false,need,turn)));
  it(`refuses text cut off in a field turned by ${turn} degrees, NeedAppearances ${need}`,async()=>refuse(await text(address,94,25,TextAlignment.Left,false,need,turn)));
}

// Draw the address with the given operators in an appearance of 60 by 340 or 340 by 60 points.
async function drawn(operators:string,box=[0,0,340,60],extra:Record<string,unknown>={},nested?:string) {
  const pdf=await text(address,340,60),widget=pdf.getPage(0).node.Annots()!.lookup(0,PDFDict),font=await pdf.embedFont(StandardFonts.Helvetica);
  const resources={Font:{F:font.ref},ExtGState:{G:{ca:0}}};
  const inner=nested===undefined?undefined:pdf.context.register(pdf.context.flateStream(nested,{Type:'XObject',Subtype:'Form',BBox:[0,0,340,30],Resources:resources} as never));
  widget.lookup(n('AP'),PDFDict).set(n('N'),pdf.context.register(pdf.context.flateStream(operators,{Type:'XObject',Subtype:'Form',BBox:box,Resources:{...resources,...(inner?{XObject:{Nested:inner}}:{})},...extra} as never)));
  return pdf;
}
type Drawing=[name:string,operators:string,box?:number[],extra?:Record<string,unknown>,nested?:string];
const show=`(${address}) Tj ET`;
it.each<Drawing>([
  ['turned by its text matrix',`BT /F 14 Tf 0 1 -1 0 30 4 Tm ${show}`,[0,0,60,340]],
  ['turned by the matrix of the appearance',`BT /F 14 Tf 4 20 Td ${show}`,[0,0,340,60],{Matrix:[0,1,-1,0,60,0]}],
  ['slanted',`BT /F 14 Tf 1 0 .2 1 4 20 Tm ${show}`],
  ['written upside down with a negative size',`BT /F -14 Tf -1 0 0 -1 4 20 Tm ${show}`],
  ['in a transparency group',`BT /F 14 Tf 4 20 Td ${show}`,[0,0,340,60],{Group:{Type:'Group',S:'Transparency'}}],
  ['in a nested drawing','q 1 0 0 1 0 10 cm /Nested Do Q',[0,0,340,60],{},`BT /F 14 Tf 4 8 Td ${show}`],
  ['in two nested clip rectangles',`0 0 m 0 60 l 340 60 l 340 0 l h h 1 1 m 1 59 l 339 59 l 339 1 l h W n BT /F 14 Tf 4 20 Td ${show}`],
  ['in a turned clip rectangle',`0 1 -1 0 60 0 cm 0 0 340 60 re W n BT /F 14 Tf 4 20 Td ${show}`,[0,0,60,340]],
])('accepts text that fits and is %s',async(_,operators,box,extra,nested)=>accept(await drawn(operators,box,extra,nested)));
it.each<Drawing>([
  ['turned by its text matrix',`BT /F 14 Tf 0 1 -1 0 30 4 Tm ${show}`,[0,0,60,95]],
  ['turned by the matrix of the appearance',`BT /F 14 Tf 4 20 Td ${show}`,[0,0,95,60],{Matrix:[0,1,-1,0,60,0]}],
  ['slanted',`BT /F 14 Tf 1 .3 -.3 1 4 20 Tm ${show}`],
  ['in a transparency group',`BT /F 14 Tf 4 20 Td ${show}`,[0,0,95,60],{Group:{Type:'Group',S:'Transparency'}}],
  ['in a nested drawing','q 1 0 0 1 0 10 cm 0 0 95 30 re W n /Nested Do Q',[0,0,340,60],{},`BT /F 14 Tf 4 8 Td ${show}`],
  ['larger than its nested drawing','.5 0 0 .5 0 0 cm /Nested Do',[0,0,340,60],{},`BT /F 28 Tf 4 8 Td ${show}`],
  ['cut by a triangle',`0 0 m 340 0 l 0 60 l h W n BT /F 14 Tf 4 20 Td ${show}`],
  ['inside a frame of two rectangles',`0 0 340 60 re 4 4 332 52 re W* n BT /F 14 Tf 4 20 Td ${show}`],
  ['inside a frame drawn in two directions',`0 0 340 60 re 4 4 m 4 56 l 336 56 l 336 4 l h W n BT /F 14 Tf 4 20 Td ${show}`],
  ['between two clip rectangles',`0 0 95 60 re 200 0 140 60 re W n BT /F 14 Tf 4 20 Td ${show}`],
  ['cut by other letters',`BT /F 14 Tf 7 Tr 4 20 Td (Example) Tj ET BT 0 Tr 4 20 Td ${show}`],
])('refuses text that is cut off or cannot be measured, %s',async(_,operators,box,extra,nested)=>refuse(await drawn(operators,box,extra,nested)));

// Losing the edge of an amount can change its value: a minus sign, a decimal
// point or a digit is narrower than two points in small type.
async function amount(value:string,size:number,over:number,alignment=TextAlignment.Right,turn=0,scale=1) {
  const pdf=await PDFDocument.create(),page=pdf.addPage([600,600]),form=pdf.getForm(),field=form.createTextField('Amount'),font=await pdf.embedFont(StandardFonts.Helvetica);
  const width=font.widthOfTextAtSize(value,size)+4-over;
  field.setAlignment(alignment);field.addToPage(page,{x:300,y:300,width,height:18,rotate:degrees(turn),font,borderWidth:1});
  field.setFontSize(size);field.setText(value);form.updateFieldAppearances(font);
  if(scale!==1)page.node.Annots()!.lookup(0,PDFDict).set(n('Rect'),pdf.context.obj([100,100,100+(width+1)*scale,100+19*scale]));
  return pdf;
}
it.each([['-12,450.00',6],['-450',7],['8450',10],['1450',6]] as const)('refuses %s in %i points when its first character is cut off',async(value,size)=>{
  for(const over of [2,2.75,3.25]) for(const turn of [0,90,180,270]) await refuse(await amount(value,size,over,TextAlignment.Right,turn));
});
it.each([['12,450',6],['4501',7],['450-',7]] as const)('refuses %s in %i points when its last character is cut off',async(value,size)=>{
  for(const over of [2,2.75,3.25]) await refuse(await amount(value,size,over,TextAlignment.Left));
});
it('judges the cut off part by the size of the letters, not by the scale of the field',async()=>{
  for(const scale of [.25,4]) {await refuse(await amount('-450',8,2.5,TextAlignment.Right,0,scale));await accept(await amount('-450',8,0,TextAlignment.Right,0,scale));}
});
it.each(['-12,450.00','8450','1450'])('accepts %s in a field of exactly its width',async value=>{
  for(const size of [6,10]) for(const turn of [0,90]) await accept(await amount(value,size,0,TextAlignment.Right,turn));
});
it.each([
  ['a decimal point below the edge',`0 10 340 50 re W n BT /F 7 Tf 4 9.4 Td (${address}. 12.50) Tj ET`],
  ['the top of a character',`0 0 340 29 re W n BT /F 14 Tf 4 20 Td ${show}`],
])('refuses a drawing without %s',async(_,operators)=>refuse(await drawn(operators)));
it('accepts a large digit trimmed by a twentieth of its height',async()=>accept(await drawn(`0 0 340 40.5 re W n BT /F 30 Tf 4 20 Td (${address.slice(0,3)}) Tj /F 8 Tf (${address.slice(3)}) Tj ET`)));
it('accepts trimmed tails of letters',async()=>accept(await drawn(`0 18.5 340 40 re W n BT /F 14 Tf 4 20 Td ${show}`)));

it.each([['beyond the page',[950,400,1290,460]],['across the edge of the page',[800,400,1140,460]],['too small to read',[10,10,12,10.5]],['without any area',[10,10,10,10]]])('refuses a filled field %s',async(_,rect)=>{
  const pdf=await drawn(`BT /F 14 Tf 4 20 Td ${show}`);
  pdf.getPage(0).node.Annots()!.lookup(0,PDFDict).set(n('Rect'),pdf.context.obj(rect));
  await refuse(pdf);
});
it('accepts a field crossing the edge of the page with its text inside',async()=>{
  const pdf=await text('Short',340,30);
  pdf.getPage(0).node.Annots()!.lookup(0,PDFDict).set(n('Rect'),pdf.context.obj([800,400,1140,430]));
  await accept(pdf);
});
it('refuses text drawn with no width',async()=>refuse(await drawn(`BT /F 14 Tf 0 Tz 4 20 Td ${show}`)));
