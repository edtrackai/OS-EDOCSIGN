// Run after compiling the project and copying its assets. Use --forms for timings
// and --seed N --variants COUNT --safety-seconds SECONDS for CI. Use
// --duration SECONDS for a time-based search and optionally --corpus PATH.
// The second viewer requires Python with pymupdf and numpy. --jobs sets the
// number of parallel lanes; --generate FILE --count COUNT --profile PROFILE
// creates a form for a fresh-process --inspect FILE measurement.
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import workerThreads from 'node:worker_threads';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';

const { values: options } = parseArgs({options:{seed:{type:'string',default:'42'},duration:{type:'string'},variants:{type:'string'},'safety-seconds':{type:'string'},corpus:{type:'string'},jobs:{type:'string',default:'2'},forms:{type:'boolean'},generate:{type:'string'},inspect:{type:'string'},render:{type:'boolean'},profile:{type:'string',default:'standard'},count:{type:'string',default:'1000'},font:{type:'string'},shard:{type:'string',default:'0'},shards:{type:'string',default:'1'},'variants-only':{type:'boolean'}}});
const engine = options.render ? undefined : (await import('../dist/pdf/index.js')).createPdfEngine();
const require = createRequire(import.meta.url);
const fontRoot = dirname(require.resolve('pdfjs-dist/package.json'));
async function form(count,profile=options.profile) {
  const {PDFDocument,PDFString,StandardFonts}=await import('pdf-lib');
  const pdf = await PDFDocument.create({updateMetadata:false});
  const context = pdf.context, fields = [], fonts=[];
  if(profile==='shared-font'){
    const {default:fontkit}=await import('@pdf-lib/fontkit');
    pdf.registerFontkit(fontkit);
    fonts.push(await pdf.embedFont(await readFile(options.font??new URL('../src/pdf/DejaVuSans.ttf',import.meta.url)),{subset:false}));
  } else {
    const names=Object.values(StandardFonts).filter(name=>!['Symbol','ZapfDingbats'].includes(name));
    for(let i=0;i<(profile==='fonts'?100:1);i++)fonts.push(await pdf.embedFont(profile==='fonts'?names[i%names.length]:StandardFonts.Helvetica));
  }
  let nested;
  if(profile==='nested') {
    const image=context.register(context.flateStream(Uint8Array.of(0,0,0,0,0,0,0,0,0,0,0,0),{Type:'XObject',Subtype:'Image',Width:2,Height:2,ColorSpace:'DeviceRGB',BitsPerComponent:8}));
    nested=context.register(context.flateStream('q 2 0 0 2 0 0 cm /Image Do Q',{Type:'XObject',Subtype:'Form',BBox:[0,0,100,22],Resources:{XObject:{Image:image}}}));
    for(let depth=0;depth<8;depth++)nested=context.register(context.flateStream('/Nested Do',{Type:'XObject',Subtype:'Form',BBox:[0,0,100,22],Resources:{XObject:{Nested:nested}}}));
  }
  const resources=fonts.map(font=>context.register(context.obj({Font:{F:font.ref},...(nested?{XObject:{Nested:nested}}:{})})));
  let page;
  for (let i=0;i<count;i++) {
    if (i%100===0) page=pdf.addPage([600,600]);
    const x=10+(i%5)*115, y=10+Math.floor((i%100)/5)*28;
    const value=profile==='long'?'A'.repeat(17000):String(i);
    const fontIndex=i%fonts.length, encoded=fonts[fontIndex].encodeText(value).toString();
    const ap=context.register(context.flateStream(`${nested?'/Nested Do ':''}BT /F 12 Tf 2 7 Td ${encoded} Tj ET`,{Type:'XObject',Subtype:'Form',BBox:[0,0,100,22],Resources:resources[fontIndex]}));
    const field=context.register(context.obj({Type:'Annot',Subtype:'Widget',FT:'Tx',T:PDFString.of(`Field${i}`),V:PDFString.of(value),F:4,Rect:[x,y,x+100,y+22],AP:{N:ap},P:page.ref}));
    fields.push(field);page.node.addAnnot(field);
  }
  pdf.catalog.set(context.obj('AcroForm'),context.obj({Fields:fields}));
  return pdf.save({updateFieldAppearances:false});
}
// The default corpus is built entirely here, including two legitimate linked
// incremental revisions. No downloads or external example PDFs are needed.
async function generatedSources() {
  const {PDFDocument,PDFName,PDFNumber,PDFString,StandardFonts,rgb,degrees}=await import('pdf-lib');
  const n=PDFName.of;
  const sources=[];
  async function document(width=320,height=240) {
    const pdf=await PDFDocument.create({updateMetadata:false});
    const page=pdf.addPage([width,height]),font=await pdf.embedFont(StandardFonts.Helvetica);
    return {pdf,page,font};
  }
  async function add(file,pdf,settings={}) {
    sources.push({file,bytes:await pdf.save({updateFieldAppearances:false,...settings})});
  }
  function heading(page,font,text) {page.drawText(text,{font,size:14,x:20,y:page.getHeight()-30});}

  const text=await document();
  heading(text.page,text.font,'Quarterly statement');
  for(let row=0;row<5;row++) {
    const y=175-row*23;
    text.page.drawRectangle({x:20,y:y-5,width:280,height:23,borderWidth:0.6,borderColor:rgb(0.2,0.2,0.2),color:row%2?rgb(0.94,0.95,0.97):rgb(1,1,1)});
    text.page.drawText(`Item ${row+1}`,{font:text.font,size:10,x:26,y});
    text.page.drawText(`${(row+1)*17}.50`,{font:text.font,size:10,x:225,y});
  }
  await add('generated text and table',text.pdf,{useObjectStreams:false});

  const picture=await document();
  heading(picture.page,picture.font,'Picture and drawing');
  const pixels=new Uint8Array(48*32*3);
  for(let y=0;y<32;y++)for(let x=0;x<48;x++) {
    const index=(y*48+x)*3;
    pixels[index]=x*5;pixels[index+1]=y*7;pixels[index+2]=(x+y)%2?200:40;
  }
  const image=picture.pdf.context.register(picture.pdf.context.flateStream(pixels,{Type:'XObject',Subtype:'Image',Width:48,Height:32,ColorSpace:'DeviceRGB',BitsPerComponent:8}));
  const key=picture.page.node.newXObject('Sample',image);
  picture.page.node.addContentStream(picture.pdf.context.register(picture.pdf.context.flateStream(`q 144 0 0 96 20 40 cm ${key} Do Q`)));
  picture.page.drawEllipse({x:230,y:90,xScale:40,yScale:30,color:rgb(0.1,0.4,0.7)});
  await add('generated raster and vector picture',picture.pdf);

  const rotated=await document(420,300);
  heading(rotated.page,rotated.font,'Rotated and cropped');
  rotated.page.setCropBox(5,10,400,280);rotated.page.setRotation(degrees(90));
  rotated.page.drawText('The whole line must survive.',{font:rotated.font,x:35,y:100,size:15});
  await add('generated rotated page',rotated.pdf);

  const large=await document(2400,1800);
  heading(large.page,large.font,'Large drawing');
  for(let i=0;i<12;i++)large.page.drawLine({start:{x:40,y:100+i*125},end:{x:2320,y:100+i*125},color:rgb(0.3,0.3,0.3),thickness:2});
  large.page.drawText('Large page marking',{font:large.font,size:36,x:200,y:500});
  await add('generated large page',large.pdf);

  const blank=await document();
  heading(blank.page,blank.font,'Unfilled form');
  const context=blank.pdf.context,fields=[];
  for(const [index,type] of ['Tx','Ch','Sig','Btn'].entries()) {
    const y=150-index*30;
    blank.page.drawText(type,{font:blank.font,size:10,x:20,y:y+5});
    const widget=context.obj({Type:'Annot',Subtype:'Widget',FT:type,T:PDFString.of(`Empty${index}`),Rect:[90,y,230,y+20],F:4,P:blank.page.ref,MK:{BC:[0,0,0]}});
    widget.set(n('DA'),PDFString.of('/Helv 10 Tf 0 g'));
    if(type==='Btn'){widget.set(n('V'),n('Off'));widget.set(n('AS'),n('Off'));}
    if(type==='Tx'||type==='Ch')widget.set(n('V'),PDFString.of(''));
    if(type==='Tx'){
      // A reader may regenerate a differently coloured border for this empty field.
      widget.set(n('MK'),context.obj({BC:[1,0,0]}));
      widget.set(n('AP'),context.obj({N:context.register(context.flateStream('0 G 1 w 0.5 0.5 139 19 re S',{Type:'XObject',Subtype:'Form',BBox:[0,0,140,20]}))}));
    }
    if(type==='Ch'){widget.set(n('Ff'),PDFNumber.of(131072));widget.set(n('Opt'),context.obj([PDFString.of('First'),PDFString.of('Second')]));}
    if(type==='Sig')widget.set(n('AP'),context.obj({N:context.register(context.flateStream('% blank\n',{Type:'XObject',Subtype:'Form',BBox:[0,0,140,20]}))}));
    const ref=context.register(widget);fields.push(ref);blank.page.node.addAnnot(ref);
  }
  blank.pdf.catalog.set(n('AcroForm'),context.obj({Fields:fields,NeedAppearances:true,DA:PDFString.of('/Helv 10 Tf 0 g'),DR:{Font:{Helv:blank.font.ref}}}));
  await add('generated empty form',blank.pdf);
  sources.push({file:'generated filled form',bytes:await form(6,'standard')});

  for(const useObjectStreams of [false,true]) {
    const original=await document();
    heading(original.page,original.font,'First revision');
    const bytes=Buffer.from(await original.pdf.save({useObjectStreams,updateFieldAppearances:false}));
    const previous=Number(/startxref\s+(\d+)\s+%%EOF/.exec(bytes.toString('latin1'))?.[1]);
    if(!Number.isSafeInteger(previous))throw new Error('Generated revision has no cross-reference offset');
    const size=Number(/\/Size\s+(\d+)/.exec(bytes.subarray(previous).toString('latin1'))?.[1]);
    if(!Number.isSafeInteger(size)||size<=original.page.ref.objectNumber)throw new Error('Generated revision has no valid cross-reference size');
    original.page.node.set(n('Rotate'),PDFNumber.of(180));
    const ref=original.page.ref,offset=bytes.length+1;
    const revision=Buffer.from(`${ref.objectNumber} ${ref.generationNumber} obj\n${original.page.node.toString()}\nendobj\n`,'latin1');
    const xref=Buffer.from(`xref\n${ref.objectNumber} 1\n${String(offset).padStart(10,'0')} ${String(ref.generationNumber).padStart(5,'0')} n \ntrailer\n<< /Size ${size} /Root ${original.pdf.context.trailerInfo.Root} /Prev ${previous} >>\nstartxref\n${offset+revision.length}\n%%EOF\n`,'latin1');
    sources.push({file:`generated incremental ${useObjectStreams?'stream':'table'}`,bytes:Buffer.concat([bytes,Buffer.from('\n'),revision,xref])});
  }
  return sources;
}

async function measure(bytes,count) {
  const start=performance.now(), initial=process.memoryUsage.rss();
  let peak=initial,answer='accepted',heap=0,external=0,hasStats=false;
  const OriginalWorker=workerThreads.Worker;
  // Sample the actual inspection worker's heap independently of process RSS.
  // This instrumentation is confined to the standalone measurement command.
  workerThreads.Worker=class extends OriginalWorker {
    constructor(...args){
      super(...args);
      if(typeof this.getHeapStatistics!=='function')return;
      let pending=false;
      const poll=setInterval(()=>{
        if(pending)return;
        pending=true;
        this.getHeapStatistics().then(stats=>{
          hasStats=true;heap=Math.max(heap,stats.used_heap_size);external=Math.max(external,stats.external_memory);
        },()=>{}).finally(()=>{pending=false;});
      },20);
      this.once('exit',()=>clearInterval(poll));
    }
  };
  syncBuiltinESMExports();
  const sample=setInterval(()=>{peak=Math.max(peak,process.memoryUsage.rss());},10);
  try {await engine.inspect(bytes);} catch(error) {answer=error.code??String(error);}
  finally {clearInterval(sample);workerThreads.Worker=OriginalWorker;syncBuiltinESMExports();}
  const mib=n=>Math.round(n/1048576);
  console.log(JSON.stringify({count,bytes:bytes.length,answer,ms:Math.round(performance.now()-start),rssMiB:mib(peak),rssIncreaseMiB:mib(peak-initial),workerHeapMiB:hasStats?mib(heap):null,workerExternalMiB:hasStats?mib(external):null}));
}
function frames(documents) {
  const parts=[];
  for(const bytes of documents){const length=Buffer.alloc(4);length.writeUInt32BE(bytes.length);parts.push(length,bytes);}
  return Buffer.concat(parts);
}
function readFrames(bytes) {
  const parts=[];
  for(let offset=0;offset<bytes.length;){const length=bytes.readUInt32BE(offset);offset+=4;parts.push(bytes.subarray(offset,offset+length));offset+=length;}
  return parts;
}
// An empty widget can have viewer-generated chrome. Only exempt widgets that
// have no stored value/default, selection, or drawing in their normal appearance.
async function emptyChrome(bytes) {
  const {PDFDocument,PDFName,PDFArray,PDFDict,PDFRawStream,PDFString,PDFHexString,PDFNumber,PDFNull,decodePDFRawStream}=await import('pdf-lib');
  const {createAppearanceCheck}=await import('../dist/pdf/appearance-operators.mjs');
  const pdf=await PDFDocument.load(bytes,{updateMetadata:false,throwOnInvalidObject:true});
  const n=PDFName.of,draws=createAppearanceCheck(pdf.context,true,true),contentDraws=createAppearanceCheck(pdf.context,false,true,true);
  function inherited(field,key) {
    const seen=new Set();
    while(field instanceof PDFDict&&!seen.has(field)){
      seen.add(field);if(field.has(n(key)))return field.lookup(n(key));field=field.lookup(n('Parent'));
    }
  }
  function empty(value,type) {
    return value===undefined||value===PDFNull||(type===n('Btn')&&value===n('Off'))||
      ((value instanceof PDFString||value instanceof PDFHexString)&&!value.decodeText().trim())||
      (value instanceof PDFArray&&value.size()===0);
  }
  function color(style,key) {
    const values=style instanceof PDFDict?style.lookup(n(key)):undefined;
    return values instanceof PDFArray&&[1,3,4].includes(values.size())&&values.asArray().every((_,i)=>{
      const value=values.lookup(i);return value instanceof PDFNumber&&value.asNumber()>=0&&value.asNumber()<=1;
    });
  }
  // Recognise ordinary full-box rectangular fills and outlines. Other vector
  // artwork, text, images, nested forms and uncertain operators stay content.
  function rectangularDecoration(picture) {
    const bbox=picture.dict.lookup(n('BBox'));
    if(!(bbox instanceof PDFArray)||bbox.size()!==4||picture.getContents().length>65536)return;
    const bounds=bbox.asArray().map((_,i)=>bbox.lookup(i));
    if(bounds.some(value=>!(value instanceof PDFNumber)))return;
    const [l,b,r,t]=bounds.map(value=>value.asNumber()),width=r-l,height=t-b;
    if(!(width>0&&height>0))return;
    const tolerance=Math.max(1,Math.min(3,Math.min(width,height)/10));
    const data=Buffer.from(decodePDFRawStream(picture).decode()).toString('latin1').replace(/%[^\r\n]*/g,'').trim();
    if(data.length>65536)return;
    const tokens=data.replace(/\[[\s\d.+-]*\]/g,' 0 ').split(/\s+/),operands=[];
    let rectangle,background=false,border=0,lineWidth=1;
    for(const token of tokens){
      if(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(token)){operands.push(Number(token));continue;}
      if(token==='re'){
        if(operands.length!==4)return;
        const [x,y,w,h]=operands;
        if(w<=0||h<=0||Math.max(Math.abs(x-l),Math.abs(y-b),Math.abs(x+w-r),Math.abs(y+h-t))>tolerance)return;
        rectangle=Math.max(Math.abs(x-l),Math.abs(y-b),Math.abs(x+w-r),Math.abs(y+h-t));
      } else if(token==='cm') {
        if(operands.length!==6)return;
        const [a,cross1,cross2,d,x,y]=operands;
        if(Math.abs(a-1)>0.05||Math.abs(d-1)>0.05||cross1!==0||cross2!==0||Math.abs(x)>tolerance||Math.abs(y)>tolerance)return;
      } else if(token==='w') {
        if(operands.length!==1||operands[0]<0||operands[0]>tolerance*2)return;
        lineWidth=operands[0];
      } else if(['f','F','f*','B','B*','b','b*','S','s'].includes(token)) {
        if(rectangle===undefined)return;
        if(['f','F','f*','B','B*','b','b*'].includes(token))background=true;
        if(['B','B*','b','b*','S','s'].includes(token))border=Math.max(border,rectangle+lineWidth);
        rectangle=undefined;
      } else if(token==='n')rectangle=undefined;
      else if(!['q','Q','W','W*','g','G','rg','RG','k','K','J','j','M','d'].includes(token))return;
      operands.length=0;
    }
    return {background,border};
  }
  const regions=[];
  for(const [index,page] of pdf.getPages().entries())for(const ref of page.node.Annots()?.asArray()??[]) {
    const widget=pdf.context.lookup(ref);
    if(!(widget instanceof PDFDict)||widget.lookup(n('Subtype'))!==n('Widget'))continue;
    const type=inherited(widget,'FT'),current=inherited(widget,'V'),stored=current===undefined?inherited(widget,'DV'):current;
    const ap=widget.lookup(n('AP'));
    const value=type===n('Tx')&&stored===n('Off')&&ap===undefined?undefined:stored;
    const state=widget.lookup(n('AS'));
    const indices=type===n('Ch')?inherited(widget,'I'):undefined;
    if((indices instanceof PDFArray&&indices.size()>0)||!empty(value,type)||(type===n('Btn')&&state!==undefined&&state!==PDFNull&&state!==n('Off')))continue;
    const normal=ap instanceof PDFDict?ap.lookup(n('N')):undefined;
    const picture=normal instanceof PDFRawStream?normal:normal instanceof PDFDict&&state instanceof PDFName?normal.lookup(state):normal instanceof PDFDict&&type===n('Btn')?normal.lookup(n('Off')):undefined;
    let decoration;
    if(picture instanceof PDFRawStream&&draws(picture,page.node.Resources())){
      if(contentDraws(picture,page.node.Resources()))continue;
      decoration=rectangularDecoration(picture);
      if(!decoration)continue;
    }
    const rect=widget.lookup(n('Rect'));
    if(!(rect instanceof PDFArray)||rect.size()!==4)continue;
    const coordinates=rect.asArray().map((_,i)=>rect.lookup(i));
    if(coordinates.some(value=>!(value instanceof PDFNumber)||!Number.isFinite(value.asNumber())))continue;
    const style=widget.lookup(n('MK')),bs=widget.lookup(n('BS')),legacy=widget.lookup(n('Border'));
    const storedWidth=bs instanceof PDFDict?bs.lookup(n('W')):legacy instanceof PDFArray?legacy.lookup(2):undefined;
    const width=storedWidth instanceof PDFNumber?storedWidth.asNumber():1;
    const border=!(picture instanceof PDFRawStream)&&color(style,'BC')&&Number.isFinite(width)?Math.max(0,width):0;
    regions.push({page:index+1,rect:coordinates.map(value=>value.asNumber()),background:decoration?.background??(!(picture instanceof PDFRawStream)&&color(style,'BG')),border:decoration?.border??border});
  }
  return regions;
}

function pixelDifference(a,b,page,box,chrome=[],base) {
  if(!a||!b||a.width!==b.width||a.height!==b.height)
    return {page,dimensions:[a&&[a.width,a.height],b&&[b.width,b.height]],content:1};
  const view=value=>Buffer.from(value.data.buffer,value.data.byteOffset,value.data.byteLength);
  const left=view(a),right=view(b),under=base&&base.width===a.width&&base.height===a.height?view(base):undefined;
  if(left.equals(right))return undefined;
  const mask=box?.page===page?box:undefined,stride=a.width*4;
  const delta=(first,offset,second,other)=>Math.max(Math.abs(first[offset]-second[other]),Math.abs(first[offset+1]-second[other+1]),Math.abs(first[offset+2]-second[other+2]),Math.abs(first[offset+3]-second[other+3]));
  // Small changes at a high-contrast edge can be rasterisation differences.
  // Retain larger changes and lower-contrast changes on otherwise flat areas.
  function edge(data,x,y,offset) {
    for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++) {
      if((dx||dy)&&x+dx>=0&&x+dx<a.width&&y+dy>=0&&y+dy<a.height&&delta(data,offset,data,offset+dy*stride+dx*4)>32)return true;
    }
    return false;
  }
  let changed=0,strong=0,max=0,content=0;
  for(let y=0;y<a.height;y++) {
    const row=y*stride;
    if(left.subarray(row,row+stride).equals(right.subarray(row,row+stride)))continue;
    for(let x=0;x<a.width;x++) {
      if(mask&&x>=Math.floor(mask.x)&&x<Math.ceil(mask.x+mask.width)&&y>=Math.floor(mask.y)&&y<Math.ceil(mask.y+mask.height))continue;
      const offset=row+x*4,difference=delta(left,offset,right,offset);
      if(!difference)continue;
      const decoration=chrome.some(region=>{
        const [l,t,r,b]=region.rect;
        if(x<Math.floor(l)-1||x>=Math.ceil(r)+1||y<Math.floor(t)-1||y>=Math.ceil(b)+1)return false;
        if(under&&delta(under,offset,right,offset)<=4)return true;
        if(region.background&&x>=l&&x<r&&y>=t&&y<b)return true;
        return region.border>0&&Math.min(Math.abs(x-l),Math.abs(x-r),Math.abs(y-t),Math.abs(y-b))<=region.border+1;
      });
      if(decoration)continue;
      changed++;max=Math.max(max,difference);if(difference>16)strong++;
      if(difference>32||(difference>4&&!edge(left,x,y,offset)&&!edge(right,x,y,offset)))content++;
    }
  }
  return changed?{page,changed,strong,max,content}:undefined;
}

async function render(documents,box,chrome=[]) {
  const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
  const {isHarmlessPdfWarning}=await import('../src/page/client/pdf-warnings.js');
  const warnings=[],warn=console.warn,logError=console.error;
  console.warn=(...args)=>{if(typeof args[0]==='string'&&args[0].startsWith('Warning: ')&&!isHarmlessPdfWarning(...args))warnings.push(args[0]);warn(...args);};
  console.error=(...args)=>{warnings.push(String(args[0]??'Viewer error'));logError(...args);};
  const loading=documents.map(bytes=>getDocument({
    data:new Uint8Array(bytes),standardFontDataUrl:join(fontRoot,'standard_fonts')+'/',
    cMapUrl:join(fontRoot,'cmaps')+'/',cMapPacked:true,wasmUrl:join(fontRoot,'wasm')+'/',
    isEvalSupported:false,useWasm:false,enableXfa:false,disableFontFace:true,useSystemFonts:false,
    disableWorkerRendering:true,isImageDecoderSupported:false,stopAtErrors:true,
  }));
  const differences={presented:[],sealed:[]};
  try {
    const docs=await Promise.all(loading.map(task=>task.promise));
    async function pixels(doc,i,annotationMode=1){
      if(i>doc.numPages)return undefined;
      const page=await doc.getPage(i),viewport=page.getViewport({scale:1});
      const width=Math.ceil(viewport.width),height=Math.ceil(viewport.height);
      const {canvas,context}=doc.canvasFactory.create(width,height);
      await page.render({canvas,canvasContext:context,viewport,annotationMode}).promise;
      const data=context.getImageData(0,0,width,height).data;
      page.cleanup();canvas.width=0;canvas.height=0;
      return {data,width,height,viewport};
    }
    for(let i=1;i<=Math.max(docs[0].numPages,docs[1].numPages);i++) {
      const [before,after,final]=await Promise.all(docs.map(doc=>pixels(doc,i)));
      const regions=before?chrome.filter(region=>region.page===i).map(region=>{
        const [a,b,c,d,e,f]=before.viewport.transform,[x,y,X,Y]=region.rect;
        const corners=[[x,y],[x,Y],[X,y],[X,Y]].map(([px,py])=>[a*px+c*py+e,b*px+d*py+f]);
        const xs=corners.map(point=>point[0]),ys=corners.map(point=>point[1]);
        return {...region,rect:[Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)]};
      }):[];
      const base=regions.length?await pixels(docs[0],i,0):undefined;
      const presented=pixelDifference(before,after,i,undefined,regions,base),sealed=pixelDifference(after,final,i,box);
      if(presented)differences.presented.push(presented);
      if(sealed)differences.sealed.push(sealed);
    }
    if(box&&docs[2].numPages!==docs[1].numPages)differences.sealed.push({page:docs[1].numPages+1,pageCounts:[docs[1].numPages,docs[2].numPages],content:1});
    for(let page=Math.max(docs[0].numPages,docs[1].numPages)+1;page<=docs[2].numPages;page++)await pixels(docs[2],page);
    if(warnings.length)throw new Error(`Signing viewer reported: ${warnings[0]}`);
    return differences;
  } finally {console.warn=warn;console.error=logError;await Promise.all(loading.map(task=>task.destroy()));}
}
function command(program,args,bytes) {
  return new Promise((resolve,reject)=>{
    const child=spawn(program,args,{stdio:['pipe','pipe','pipe']});
    let output='',errors='',finished=false;
    const timer=setTimeout(()=>{child.kill('SIGKILL');finish(new Error('render deadline'));},60000);
    function finish(error,value){if(finished)return;finished=true;clearTimeout(timer);error?reject(error):resolve(value);}
    child.on('error',finish);
    child.stderr.on('data',data=>{errors=(errors+data).slice(-2000);});
    child.stdout.on('data',data=>{output+=data;if(output.length>1_000_000){child.kill('SIGKILL');finish(new Error('renderer output limit'));}});
    child.on('close',code=>{if(code)finish(new Error(`renderer exited ${code}: ${errors.trim().slice(-600)}`));else try{finish(undefined,JSON.parse(output.trim().split('\n').at(-1)));}catch(error){finish(error);}});
    child.stdin.on('error',()=>{});child.stdin.end(bytes);
  });
}
const pythonRender = `import sys,json,pymupdf,numpy as np,math,re
pymupdf.TOOLS.reset_mupdf_warnings()
raw=sys.stdin.buffer.read()
size=int.from_bytes(raw[:4],'big');metadata=json.loads(raw[4:4+size]);raw=raw[4+size:]
box=metadata.get('box');chrome=metadata.get('chrome',[])
docs=[]
while raw:
 size=int.from_bytes(raw[:4],'big');docs.append(pymupdf.open(stream=raw[4:4+size],filetype='pdf'));raw=raw[4+size:]
def pixels(doc,i,annots=True):
 if i>=len(doc): return None
 p=doc[i].get_pixmap(annots=annots);return (p.width,p.height,np.frombuffer(p.samples,dtype=np.uint8).reshape(p.height,p.width,3))
def edges(a):
 a=a.astype(np.int16);result=np.zeros(a.shape[:2],dtype=bool)
 for dy,dx in ((0,1),(1,0),(1,1),(1,-1)):
  y1=slice(max(0,-dy),a.shape[0]-max(0,dy));y2=slice(max(0,dy),a.shape[0]-max(0,-dy))
  x1=slice(max(0,-dx),a.shape[1]-max(0,dx));x2=slice(max(0,dx),a.shape[1]-max(0,-dx))
  e=np.max(np.abs(a[y1,x1]-a[y2,x2]),axis=2)>32
  result[y1,x1]|=e;result[y2,x2]|=e
 return result
def difference(a,b,page,mask=None,regions=(),base=None):
 if a is None or b is None or a[:2]!=b[:2]:return {'page':page,'dimensions':[a[:2] if a else None,b[:2] if b else None],'content':1}
 if np.array_equal(a[2],b[2]):return None
 delta=np.max(np.abs(a[2].astype(np.int16)-b[2].astype(np.int16)),axis=2)
 if mask and mask['page']==page:
  delta[math.floor(mask['y']):math.ceil(mask['y']+mask['height']),math.floor(mask['x']):math.ceil(mask['x']+mask['width'])]=0
 for region in regions:
  l,t,r,bt=region['rect'];x0=max(0,math.floor(l)-1);x1=min(a[0],math.ceil(r)+1);y0=max(0,math.floor(t)-1);y1=min(a[1],math.ceil(bt)+1)
  if x0>=x1 or y0>=y1:continue
  area=delta[y0:y1,x0:x1];ignore=np.zeros(area.shape,dtype=bool)
  if base is not None and base[:2]==b[:2]:
   ignore|=np.max(np.abs(base[2][y0:y1,x0:x1].astype(np.int16)-b[2][y0:y1,x0:x1].astype(np.int16)),axis=2)<=4
  y,x=np.ogrid[y0:y1,x0:x1]
  if region['background']:ignore|=(x>=l)&(x<r)&(y>=t)&(y<bt)
  if region['border']>0:ignore|=(np.minimum(np.minimum(np.abs(x-l),np.abs(x-r)),np.minimum(np.abs(y-t),np.abs(y-bt)))<=region['border']+1)
  area[ignore]=0
 changed=int(np.count_nonzero(delta));strong=int(np.count_nonzero(delta>16));content=int(np.count_nonzero(delta>32))
 if np.any((delta>4)&(delta<=32)):
  content+=int(np.count_nonzero((delta>4)&(delta<=32)&~edges(a[2])&~edges(b[2])))
 return {'page':page,'changed':changed,'strong':strong,'max':int(delta.max()),'content':content} if changed else None
result={'presented':[],'sealed':[]}
for i in range(max(len(docs[0]),len(docs[1]))):
 a,b,c=[pixels(doc,i) for doc in docs]
 regions=[]
 for region in chrome:
  if region['page']==i+1:
   page=docs[0][i];rect=pymupdf.Rect(region['rect'])*page.transformation_matrix*page.rotation_matrix;rect.normalize()
   regions.append({**region,'rect':list(rect)})
 base=pixels(docs[0],i,False) if regions else None
 presented=difference(a,b,i+1,regions=regions,base=base);sealed=difference(b,c,i+1,mask=box)
 if presented:result['presented'].append(presented)
 if sealed:result['sealed'].append(sealed)
if box and len(docs[2])!=len(docs[1]):result['sealed'].append({'page':len(docs[1])+1,'pageCounts':[len(docs[1]),len(docs[2])],'content':1})
for i in range(max(len(docs[0]),len(docs[1])),len(docs[2])):pixels(docs[2],i)
warnings=pymupdf.TOOLS.mupdf_warnings()
if re.search(r'(?im)^(?:format|syntax|library|system|limit) error:|(?:cannot|failed to) (?:load|decode|render|draw|open)',warnings):
 raise RuntimeError(warnings[:600])
print(json.dumps(result))`;
async function pictures(documents,box,chrome) {
  const bytes=frames([Buffer.from(JSON.stringify({box:box??null,chrome})),...documents]);
  return Promise.all([command(process.execPath,[process.argv[1],'--render'],bytes),command('python',['-c',pythonRender],bytes)]);
}
async function files(dir) {
  const result=[];
  for(const entry of await readdir(dir,{withFileTypes:true})) {
    const path=join(dir,entry.name);
    if(entry.isDirectory())result.push(...await files(path));
    else if(entry.name.endsWith('.pdf')&&!entry.name.endsWith('-presented.pdf'))result.push(path);
  }
  return result.sort();
}
function random(seed) {
  let state=seed>>>0;
  return max=>{
    state=(state+0x6d2b79f5)>>>0;
    let mixed=Math.imul(state^(state>>>15),state|1);
    mixed^=mixed+Math.imul(mixed^(mixed>>>7),mixed|61);
    return Math.floor(((mixed^(mixed>>>14))>>>0)/4294967296*max);
  };
}
// Model accidental byte corruption, truncated transfers and repeated blocks.
function damage(source,pick) {
  const bytes=Buffer.from(source);
  const regions=[['random',null],['cross-reference','xref'],['cross-reference stream','/XRef'],['object stream','/ObjStm'],['length','/Length'],['value','/V '],['appearance','/AP'],['stream','stream']];
  let [region,marker]=regions[pick(regions.length)],offset=pick(bytes.length);
  if(marker){
    const found=bytes.indexOf(marker,offset),anchor=found<0?bytes.indexOf(marker):found;
    if(anchor<0)region='random';
    else offset=Math.min(bytes.length-1,anchor+pick(64));
  }
  const length=Math.min(1+pick(32),bytes.length-offset);
  let damaged;
  switch(pick(5)) {
    case 0:bytes[offset]^=1<<pick(8);damaged=bytes;break;
    case 1:damaged=bytes.subarray(0,offset);break;
    case 2:damaged=Buffer.concat([bytes.subarray(0,offset),bytes.subarray(offset+length)]);break;
    case 3:damaged=Buffer.concat([bytes.subarray(0,offset),bytes.subarray(offset,offset+length),bytes.subarray(offset)]);break;
    default:{const other=pick(Math.max(1,bytes.length-length));const first=Buffer.from(bytes.subarray(offset,offset+length));bytes.copyWithin(offset,other,other+length);first.copy(bytes,other);damaged=bytes;}
  }
  return {bytes:damaged,region};
}

async function campaign() {
  const {ERROR_DEFINITIONS,SENDER_CONFIRMATION}=await import('../dist/contract/index.js');
  const seed=Number(options.seed),jobs=Number(options.jobs),shard=Number(options.shard),shards=Number(options.shards);
  const fixed=options.variants!==undefined, variantLimit=fixed?Number(options.variants):Infinity;
  const duration=Number(fixed?options['safety-seconds']??300:options.duration??60);
  if(!Number.isSafeInteger(seed)||!Number.isFinite(duration)||duration<=0||!Number.isInteger(jobs)||jobs<1||jobs>8||!Number.isInteger(shards)||shards<1||!Number.isInteger(shard)||shard<0||shard>=shards||(fixed&&(!Number.isSafeInteger(variantLimit)||variantLimit<1||options.duration!==undefined))||(!fixed&&options['safety-seconds']!==undefined))throw new Error('Invalid campaign options');
  if(options['variants-only']&&(options.corpus||shard===0||shards<2))throw new Error('Variants-only requires a generated corpus and a companion original-checking shard');
  const deadline=performance.now()+duration*1000;
  const expectedVariants=fixed?Math.max(0,Math.ceil((variantLimit-shard)/shards)):undefined;
  let completedVariants=0;
  const safetyStop=()=>{console.error(`Campaign seed ${seed} exceeded its ${duration}-second safety limit after ${completedVariants} of ${expectedVariants} variants`);process.exit(1);};
  const safetyTimer=fixed?setTimeout(safetyStop,duration*1000):undefined;
  const sources=options.corpus?await Promise.all((await files(options.corpus)).map(async file=>({file,bytes:await readFile(file)}))):await generatedSources();
  if(options.corpus)for(const file of ['linearised-incremental.pdf','linearised-stream-incremental.pdf'])sources.unshift({file,bytes:await readFile(new URL(`../src/pdf/__tests__/${file}`,import.meta.url))});
  const accepted=[],counts={},regions={};
  let sequence=0,differences=0,contentDifferences=0,failures=0,compared=0,maxInspectionMs=0;
  async function check(label,bytes,original) {
    let inspected;
    const started=performance.now();
    try {inspected=await engine.inspect(bytes);}
    catch(error) {
      const code=error.code??'unlisted';counts[code]=(counts[code]??0)+1;
      if(original&&!options.corpus){failures++;console.log(JSON.stringify({label,error:`generated original refused: ${code}`}));}
      if(fixed&&code==='unavailable'){failures++;console.log(JSON.stringify({label,error:'Inspection unavailable during fixed campaign'}));}
      if(!Object.hasOwn(ERROR_DEFINITIONS,code)||(!code.startsWith('document_')&&code!=='unavailable')){failures++;console.log(JSON.stringify({label,error:String(error)}));}
      return;
    } finally {maxInspectionMs=Math.max(maxInspectionMs,Math.round(performance.now()-started));}
    counts.accepted=(counts.accepted??0)+1;
    if(original)accepted.push(original);
    try {
      const instant='2026-01-01T12:00:00Z',first=inspected.pages[0];
      const box=first.widthPt>=120&&first.heightPt>=50?{id:'box',signerId:'one',type:'signature',page:1,x:10,y:10,width:100,height:30}:undefined;
      const placement=box?{mode:'fields',fields:[box]}:{mode:'signature_page'};
      const sealed=await engine.seal({requestId:'campaign',title:'Campaign',senderName:'Sender',confirmedBy:'Sender',account:{id:'account',name:'Account'},allSignedAt:instant,originalSha256:inspected.sha256,presented:inspected.presented,presentedSha256:inspected.presentedSha256,placement,signers:[{signerId:'one',name:'Signer',email:'signer@example.invalid',signedAt:instant,ip:null,signature:{method:'typed',typedName:'Signer'}}],evidence:[{id:'created',type:'created',occurredAt:instant,documentSha256:inspected.presentedSha256,signerId:null,apiKeyId:null,ip:null,userAgent:null,signature:null,files:null,reason:null,statement:{version:SENDER_CONFIRMATION.version,text:SENDER_CONFIRMATION.statement,agreedBy:'Sender'}}]});
      const results=await pictures([bytes,inspected.presented,sealed.sealed],box,await emptyChrome(bytes));
      compared++;
      for(const [viewer,result] of results.entries())for(const [stage,pages] of Object.entries(result)) {
        if(pages.length){differences++;if(pages.some(page=>page.content>0))contentDifferences++;console.log(JSON.stringify({label,stage,viewer,pages}));}
      }
    } catch(error){failures++;console.log(JSON.stringify({label,error:String(error)}));}
  }
  async function originals(){
    while(sequence<sources.length&&performance.now()<deadline){const source=sources[sequence++];await check(source.file,source.bytes,source);}
  }
  if(options['variants-only'])accepted.push(...sources);
  else await Promise.all(Array.from({length:jobs},originals));
  accepted.sort((a,b)=>a.file<b.file?-1:a.file>b.file?1:0);
  const originalCount=sequence;
  if(fixed&&performance.now()>=deadline)safetyStop();
  if(!options.corpus&&!options['variants-only']&&(originalCount!==sources.length||accepted.length!==sources.length)){failures++;console.log(JSON.stringify({error:'Generated originals did not all pass inspection'}));}
  if(fixed&&failures){clearTimeout(safetyTimer);process.exitCode=1;return;}
  let variantCount=0;
  async function variants(){
    while(accepted.length&&performance.now()<deadline&&variantCount*shards+shard<variantLimit){
      const index=sources.length+variantCount++*shards+shard,pick=random(Math.imul(seed,0x9e3779b1)^Math.imul(index,0x85ebca6b)),source=accepted[pick(accepted.length)];
      const damaged=damage(source.bytes,pick);regions[damaged.region]=(regions[damaged.region]??0)+1;
      await check(`${source.file} variant ${index}`,damaged.bytes);
      completedVariants++;
    }
  }
  await Promise.all(Array.from({length:jobs},variants));
  clearTimeout(safetyTimer);
  if(fixed&&performance.now()>=deadline)safetyStop();
  if(fixed&&completedVariants!==expectedVariants){failures++;console.error(`Campaign seed ${seed} completed ${completedVariants} of ${expectedVariants} required variants`);}
  console.log(JSON.stringify({seed,shard,shards,...(fixed?{expectedVariants,safetySeconds:duration}:{duration}),originals:originalCount,variants:completedVariants,attempted:originalCount+completedVariants,counts,regions,compared,differences,contentDifferences,failures,maxInspectionMs}));
  if(failures||contentDifferences)process.exitCode=1;
}
if(options.render){const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);const [metadata,...documents]=readFrames(Buffer.concat(chunks));const {box,chrome}=JSON.parse(metadata);console.log(JSON.stringify(await render(documents,box,chrome)));}
else if(options.generate)await writeFile(options.generate,await form(Number(options.count)));
else if(options.inspect)await measure(await readFile(options.inspect),options.inspect);
else if(options.forms)for(const count of [100,1000,5000,20000])await measure(await form(count),count);
else await campaign();
