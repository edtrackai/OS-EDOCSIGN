import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { PDFDocument, PDFObjectCopier, PDFName, PDFDict, PDFArray, PDFRawStream, PDFNumber } from 'pdf-lib';

const n = PDFName.of;
const incomplete = () => { throw new Error('document_incomplete_appearance'); };
export function complexForm() {
  const error = new Error('document_unreadable');
  error.issues = [{path:'document',message:'This form is too complex to inspect. Print it to a new PDF or split it into smaller documents.'}];
  throw error;
}

// The scratch file copies the full resources of each appearance, including
// unused entries. Limit the unique streams before copying or loading them.
function checkResourceBudget(context,groups) {
  const pending=[],seen=new Set();
  for (const group of groups) pending.push(group.stream,group.resources);
  let remaining=8*1024*1024;
  while (pending.length) {
    const object=context.lookup(pending.pop());
    if (object===undefined || seen.has(object)) continue;
    seen.add(object);
    if (seen.size>50_000) complexForm();
    if (object instanceof PDFRawStream) {
      const declared=object.dict.lookup(n('Length1'));
      remaining-=Math.max(object.getContents().length,declared instanceof PDFNumber?declared.asNumber():0);
      if (!Number.isFinite(remaining)||remaining<0) complexForm();
      pending.push(object.dict);
    } else if (object instanceof PDFDict) {
      for (const value of object.values()) pending.push(value);
    } else if (object instanceof PDFArray) {
      for (const value of object.asArray()) pending.push(value);
    }
  }
}

const require = createRequire(import.meta.url);
const pdfjsRoot = dirname(require.resolve('pdfjs-dist/package.json'));

function folded(text) {
  return text.normalize('NFC').replace(/[\uFB00-\uFB06]/g, char => char.normalize('NFKC')).replace(/\p{White_Space}/gu, '');
}

function equivalent(value, picture) {
  const a = folded(value), b = folded(picture);
  if (a === b) return true;
  // Formatting may add punctuation, but may not change digits, sign or units.
  return equivalentNumber(a.replace(/\u2212/g,'-'), b.replace(/\u2212/g,'-'));
}

function equivalentNumber(a,b) {
  if (a === b) return true;
  if (!/^[\d.,:/+%()\-\p{Sc}]+$/u.test(a) || !/^[\d.,:/+%()\-\p{Sc}]+$/u.test(b) ||
      a.replace(/\D/g,'') !== b.replace(/\D/g,'') || !/\d/.test(a)) return false;
  const date = /^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}$/;
  if (date.test(a) && date.test(b)) return a.split(/[./-]/).join('/') === b.split(/[./-]/).join('/');
  const numeric = text => /^[+-]?\p{Sc}?\d+(?:[,.]\d+)*%?\p{Sc}?$/u.test(text.replace(/^\(([^()]*)\)$/,'$1'));
  if (!numeric(a) || !numeric(b)) return false;
  const negative = text => /^-/.test(text) || /^\(.*\)$/.test(text);
  const unit = text => text.match(/[\p{Sc}%]/gu)?.join('') ?? '';
  const decimalPlaces = text => {
    const number = text.replace(/[^\d.,]/g,'');
    if (/^\d+$/.test(number) || /^\d{1,3}(,\d{3})+$/.test(number)) return 0;
    // Interpret periods as decimal points unless the number has explicit
    // European grouping and a decimal comma. Reject irregular grouping.
    if (/^(?:\d+|\d{1,3}(?:,\d{3})+)\.\d+$/.test(number)) return number.length-number.lastIndexOf('.')-1;
    if (/^\d{1,3}(?:\.\d{3})+,\d+$/.test(number) || /^\d+,\d+$/.test(number)) return number.length-number.lastIndexOf(',')-1;
    return undefined;
  };
  const places = decimalPlaces(a);
  return places !== undefined && places === decimalPlaces(b) && negative(a) === negative(b) && (unit(a) === unit(b) || (!unit(a) && /^\p{Sc}+$/u.test(unit(b))));
}

// Ask the rendering library to resolve the actual glyph codes through each
// font's ToUnicode, encoding and embedded font tables. Rendering mode and
// graphics-state operations are retained in the operator list.
// The evaluator resolves widths from the font dictionaries or standard font
// metrics. Its glyph paths, when available, also give the visible outline
// (so a character's side bearings and descender do not cause false refusals).
const identity=[1,0,0,1,0,0];
function product(a,b) {
  return [a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],a[0]*b[2]+a[2]*b[3],a[1]*b[2]+a[3]*b[3],a[0]*b[4]+a[2]*b[5]+a[4],a[1]*b[4]+a[3]*b[5]+a[5]];
}
function place(matrix,x,y) { return [matrix[0]*x+matrix[2]*y+matrix[4],matrix[1]*x+matrix[3]*y+matrix[5]]; }
function bounds(points) {
  const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
  return [Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)];
}
function boxCorners([x,y,X,Y]) { return [[x,y],[X,y],[X,Y],[x,Y]]; }
function intersect(a,b) { return [Math.max(a[0],b[0]),Math.max(a[1],b[1]),Math.min(a[2],b[2]),Math.min(a[3],b[3])]; }
function inside(box,[x,y]) { return x>=box[0]&&x<=box[2]&&y>=box[1]&&y<=box[3]; }

// Separate a PDF.js path into the outlines of its parts, in form coordinates.
// A part is a rectangle when its four corners are those of its bounding box,
// also after a turn by a right angle.
function pathParts(path,matrix) {
  const parts=[];
  let points=[],straight=true;
  const close=()=>{
    if(points.length>1) {
      const [first,last]=[points[0],points.at(-1)];
      if(points.length>4&&Math.hypot(first[0]-last[0],first[1]-last[1])<.01)points.pop();
      const box=bounds(points),near=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1])<.01;
      const corners=boxCorners(box);
      const rectangle=straight&&points.length===4&&corners.every(corner=>points.some(point=>near(point,corner)))&&
        points.every((point,i)=>{const next=points[(i+1)%4];return Math.abs(point[0]-next[0])<.01||Math.abs(point[1]-next[1])<.01;});
      const turn=Math.sign(points.reduce((sum,[x,y],i)=>{const [X,Y]=points[(i+1)%points.length];return sum+x*Y-X*y;},0));
      parts.push({box,rectangle,turn});
    }
    points=[];straight=true;
  };
  for(let i=0;i<path.length;) {
    const op=path[i++],count=op===0||op===1?2:op===2?6:op===3?4:op===4?0:-1;
    if(count<0||i+count>path.length)return;
    if(op===0)close();
    if(op>1&&op<4)straight=false;
    for(let k=0;k<count;k+=2)points.push(place(matrix,path[i+k],path[i+k+1]));
    i+=count;
  }
  close();
  return parts;
}

// Everything inside the largest of several rectangles drawn in the same
// direction is visible. Any other combination can have gaps, or a shape that
// is not a rectangle.
function largestRectangle(parts,evenOdd) {
  if(!parts?.length||parts.some(part=>!part.rectangle||part.turn!==parts[0].turn)||evenOdd&&parts.length>1)return;
  const size=({box})=>(box[2]-box[0])*(box[3]-box[1]);
  return parts.reduce((best,part)=>size(part)>size(best)?part:best).box;
}

// Decide whether a point lies in a filled area. Return undefined where the
// shape of the area is not known exactly.
function covers({parts,evenOdd,clip,reach},point) {
  const around=parts.filter(part=>inside(part.box,point));
  if(!around.length||reach&&!inside(reach,point))return false;
  if(!clip||!inside(clip,point)||around.some(part=>!part.rectangle))return undefined;
  return evenOdd?around.length%2===1:around.reduce((sum,part)=>sum+part.turn,0)!==0;
}

function glyphBounds(objects,fontRef,glyph,width,size) {
  const key=`${fontRef}_path_${glyph.fontChar}`;
  const path=objects.has(key)?objects.get(key)?.path:undefined;
  if(path?.length) {
    const box=[Infinity,Infinity,-Infinity,-Infinity];
    // Endpoints lie on the outline. Bezier control points need not, so use
    // only actual outline points when deciding whether content is cut off.
    for(let i=0;i<path.length;) {
      const op=path[i++],count=op===0||op===1?2:op===2?6:op===3?4:op===4?0:-1;
      if(count<0||i+count>path.length)break;
      if(count) {
        const x=path[i+count-2]*size,y=path[i+count-1]*size;
        box[0]=Math.min(box[0],x);box[1]=Math.min(box[1],y);box[2]=Math.max(box[2],x);box[3]=Math.max(box[3],y);
      }
      i+=count;
    }
    if(box.every(Number.isFinite))return box;
  }
  // Without an outline, use the advance width and a usual height.
  return [0,0,width,(/[\p{Lu}\p{N}bdfhklt]/u.test(glyph.unicode)?.65:.45)*size];
}

// Tails that can lose more than the rest of a character without turning it into
// another one. Without its tail a Q reads as an O, a comma as a decimal point
// and a closing square bracket as a digit, so these are not in the list. Some
// italic fonts give an f, its ligatures and a sharp s a tail.
const trimmableTail=/^(?:[fgjpqy\u00DF\u0440\u0443\u0444][\u0300-\u0314]*|f[fijlt]{1,2}|[\uFB00-\uFB05]|[()@])$/u;

// The part of a character that must be visible. Losing a minus sign, a decimal
// point or the edge of a digit changes a value, so the allowance is a small
// share of the character itself, whatever the scale. A letter may lose slightly
// more at its sides, where some reach over their own width.
function readablePart([x,y,X,Y],size,letter,trimmable) {
  const em=Math.abs(size),[low,high]=[Math.min(y,Y),Math.max(y,Y)],[left,right]=[Math.min(x,X),Math.max(x,X)];
  const dx=letter?Math.min(.06*em,.25*(right-left)):Math.min(.02*em,.1*(right-left)),dy=Math.min(.055*em,.2*(high-low));
  const tail=trimmable&&size>0&&low<0?low+Math.min(.12*em,-.6*low):low;
  return [left+dx,Math.min(Math.max(low+dy,tail),high-dy),right-dx,high-dy];
}

const channels=colour=>[1,3,5].map(i=>Number.parseInt(colour.slice(i,i+2),16));
// Paint the given areas over white paper and return the resulting colour.
function painted(fills) {
  return fills.reduce((below,{colour,alpha})=>colour.map((value,i)=>value*alpha+below[i]*(1-alpha)),[255,255,255]);
}

// Decide for each line of a list whether it lies on a selection colour or in
// an outline of its own. An area behind every line is the background of the
// list. Return undefined when the marks of a line cannot be established, also
// for a picture with far more lines and areas than any real list.
function highlighting(lines,fills,strokes,frame) {
  if(!lines.length||lines.length*[...fills,...strokes].reduce((sum,mark)=>sum+mark.parts.length,0)>200_000)return [];
  const near=fill=>fill.parts.some(part=>inside(part.box,lines[0].anchor));
  const whole=({parts})=>{
    const box=bounds(parts.flatMap(part=>boxCorners(part.box)));
    return frame&&box[2]-box[0]>=.9*(frame[2]-frame[0])&&box[3]-box[1]>=.9*(frame[3]-frame[1]);
  };
  let background=fills.filter(fill=>lines.length>1?lines.every(line=>covers(fill,line.anchor)!==false):whole(fill)&&near(fill));
  // A single visible line can fill the whole list. Its selection colour is
  // then the last of several areas of that size.
  if(lines.length===1&&background.length>1)background=background.slice(0,-1);
  const outlines=strokes.flatMap(({parts,width,clip,reach,colour,alpha})=>parts.flatMap(part=>{
    const edge=[part.box[0]-width/2,part.box[1]-width/2,part.box[2]+width/2,part.box[3]+width/2];
    const around=lines.filter(line=>inside(edge,line.anchor)&&!(reach&&!inside(reach,line.anchor)));
    if(!around.length||(lines.length>1?around.length===lines.length:whole({parts:[part]})))return [];
    return [{around,colour,alpha,known:part.rectangle&&!!clip&&around.every(line=>inside(clip,line.anchor)&&inside([part.box[0]+width/2,part.box[1]+width/2,part.box[2]-width/2,part.box[3]-width/2],line.anchor))}];
  }));
  return lines.map(line=>{
    // An area painted over a line can hide it or mark it. Neither is certain.
    if(fills.slice(line.fills).some(fill=>!background.includes(fill)&&covers(fill,line.anchor)!==false))return undefined;
    const own=outlines.filter(outline=>outline.around.includes(line));
    if(own.some(outline=>!outline.known||!outline.colour))return undefined;
    const behind=fills.slice(0,line.fills).filter(fill=>covers(fill,line.anchor)!==false);
    if(behind.some(fill=>!fill.colour||covers(fill,line.anchor)===undefined&&!background.includes(fill)))return undefined;
    const on=painted(behind),off=painted(behind.filter(fill=>background.includes(fill)));
    const differs=(colour,base)=>colour.some((value,i)=>Math.abs(value-base[i])>=10);
    return differs(on,off)||own.some(({colour,alpha})=>differs(colour.map((value,i)=>value*alpha+on[i]*(1-alpha)),on));
  });
}

function drawnText(operators, OPS, objects) {
  const evenOddFills=[OPS.eoFill,OPS.eoFillStroke,OPS.closeEOFillStroke],fillers=new Set([...evenOddFills,OPS.fill,OPS.fillStroke,OPS.closeFillStroke]);
  const strokers=new Set([OPS.stroke,OPS.closeStroke,OPS.fillStroke,OPS.eoFillStroke,OPS.closeFillStroke,OPS.closeEOFillStroke]);
  const pictures=new Set(Object.entries(OPS).filter(([name])=>/^(paintImage|paintInline|paintSolid|shadingFill)/.test(name)).map(([,op])=>op));
  // Everything inside the clip is visible and nothing outside its reach.
  // An undefined clip has a shape in which no text can be shown to be complete.
  let state={mode:0,fillAlpha:1,strokeAlpha:1,colour:[0,0,0],strokeColour:[0,0,0],lineWidth:1,ctm:identity,tm:identity,clip:undefined,reach:undefined,fontSize:0,fontRef:undefined,font:undefined,charSpace:0,wordSpace:0,hScale:1,rise:0,leading:0,x:0,y:0,lineX:0,lineY:0};
  let visible=false,unknown=false,text='',cut=false,depth=0,clipPending,textClip=false,frame,group,picture=false;
  const states=[],lines=[],fills=[],strokes=[],shapes=new Map();
  function clipTo(parts,evenOdd=false) {
    const area=largestRectangle(parts,evenOdd);
    state.clip=state.clip&&area?intersect(state.clip,area):undefined;
    if(state.reach&&parts)state.reach=intersect(state.reach,parts.length?bounds(parts.flatMap(part=>boxCorners(part.box))):[0,0,0,0]);
  }
  function draw(glyphs,paint) {
    const {font,fontRef,fontSize,ctm,tm,clip,reach,hScale,rise,charSpace,wordSpace}=state;
    const matrix=font?.fontMatrix??[.001,0,0,.001,0,0];
    const transform=product(ctm,tm);
    const measurable=clip&&transform.every(Number.isFinite)&&Number.isFinite(fontSize)&&font&&!font.isInvalidPDFjsFont&&!font.isType3Font&&!font.vertical;
    let run='',hasText=false,hasUnknown=false,intersects=false,runCut=false,runTrimmed=false,start,end;
    const outside=box=>box[0]<clip[0]-.01||box[1]<clip[1]-.01||box[2]>clip[2]+.01||box[3]>clip[3]+.01;
    let area;
    for(const glyph of glyphs) {
      if(typeof glyph==='number') {state.x-=glyph*fontSize/1000*hScale;continue;}
      if(!glyph)continue;
      const width=glyph.width*fontSize*matrix[0];
      const ink=!glyph.isSpace&&typeof glyph.unicode==='string'&&/[^\p{White_Space}\p{C}]/u.test(glyph.unicode);
      if(paint && ink) {
        start??=state.x;end=state.x+(Number.isFinite(width)?width*hScale:0);
        if(!measurable||!Number.isFinite(width)) {cut=runCut=true;intersects=true;}
        else {
          const trimmable=trimmableTail.test(String(glyph.unicode).normalize('NFD'));
          const [x,y,X,Y]=readablePart(glyphBounds(objects,fontRef,glyph,width,fontSize),fontSize,/\p{L}/u.test(glyph.unicode),trimmable);
          const around=(low,high)=>bounds(boxCorners([state.x+x*hScale,state.y+rise+low,state.x+X*hScale,state.y+rise+high]).map(([a,b])=>place(transform,a,b)));
          const box=around(y,Y);
          area=area?bounds([...boxCorners(area),...boxCorners(box)]):box;
          cut||=outside(box);
          // List boxes commonly trim the tails of their last visible line.
          // Everything else of that line must still be complete.
          const tail=trimmable&&fontSize>0&&y<0&&Y>0;
          runCut||=outside(tail?around(0,Y):box);
          runTrimmed||=tail&&outside(box);
          if(box[2]>=reach[0]&&box[0]<=reach[2]&&box[3]>=reach[1]&&box[1]<=reach[3])intersects=true;
        }
      }
      if(paint) {
        if(typeof glyph.unicode!=='string'||!glyph.unicode||/[\uFFFD\p{Co}\p{Cc}]/u.test(glyph.unicode)) {
          if(!glyph.isSpace){hasUnknown=true;intersects=true;}
        } else {run+=glyph.unicode;if(ink)hasText=true;}
      }
      state.x+=((Number.isFinite(width)?width:0)+charSpace+(glyph.isSpace?wordSpace:0))*hScale;
    }
    if(!paint||!intersects&&hasText)return;
    if(hasText||hasUnknown){visible=true;unknown||=hasUnknown;}
    text+=run;
    if(area) {
      // Keep the direction and size of the letters to judge them on the page.
      const shape=[transform[0]*fontSize*hScale,transform[1]*fontSize*hScale,transform[2]*fontSize,transform[3]*fontSize];
      const key=shape.map(value=>value.toFixed(3)).join(' '),known=shapes.get(key);
      shapes.set(key,{shape,area:known?bounds([...boxCorners(known.area),...boxCorners(area)]):area});
    }
    if(!run||start===undefined)return;
    // Runs on one baseline form a line, whatever the direction of the text.
    const length=Math.hypot(transform[0],transform[1])||1,along=[transform[0]/length,transform[1]/length],up=[-along[1],along[0]];
    const from=place(transform,start,state.y+rise),to=place(transform,end,state.y+rise),middle=place(transform,start,state.y+rise+.3*fontSize);
    const on=(axis,point)=>axis[0]*point[0]+axis[1]*point[1];
    const s=[on(along,from),on(along,to)],height=on(up,middle),baseline=on(up,from);
    const last=lines.at(-1);
    if(last&&Math.abs(last.baseline-baseline)<.5&&on(last.along,along)>.999) {
      last.text+=run;last.cut||=runCut;last.trimmed||=runTrimmed;if(area)last.area=last.area?bounds([...boxCorners(last.area),...boxCorners(area)]):area;last.range=[Math.min(last.range[0],...s),Math.max(last.range[1],...s)];
    } else lines.push({text:run,cut:runCut,trimmed:runTrimmed,area,along,up,baseline,height,range:[Math.min(...s),Math.max(...s)],fills:fills.length});
  }
  for(let i=0;i<operators.fnArray.length;i++) {
    const op=operators.fnArray[i],args=operators.argsArray[i];
    if(op===OPS.beginGroup)group=args[0];
    else if(op===OPS.paintFormXObjectBegin) {
      states.push({...state});state={...state};
      if(depth++===0) {
        // The box and the content of an appearance share one coordinate
        // system. Its own matrix turns both and cannot change the fit.
        state.ctm=identity;frame=args[1]?Array.from(args[1]):undefined;state.clip=state.reach=frame;
      } else {
        const box=args[1]??group?.bbox;
        if(args[0])state.ctm=product(state.ctm,args[0]);
        if(box)clipTo(pathParts([0,box[0],box[1],1,box[2],box[1],1,box[2],box[3],1,box[0],box[3],4],state.ctm));
      }
      group=undefined;
    } else if(op===OPS.paintFormXObjectEnd||op===OPS.restore) {
      if(op===OPS.paintFormXObjectEnd)depth--;
      state=states.pop()??state;
    } else if(op===OPS.save)states.push({...state});
    else if(op===OPS.transform)state.ctm=product(state.ctm,args);
    else if(op===OPS.clip||op===OPS.eoClip)clipPending=op;
    else if(op===OPS.constructPath) {
      const path=args?.[1]?.[0],parts=path?pathParts(path,state.ctm):undefined;
      if(fillers.has(args?.[0])&&state.fillAlpha>0) {
        if(!parts)picture=true;
        else fills.push({parts,evenOdd:evenOddFills.includes(args[0]),clip:state.clip,reach:state.reach,colour:state.colour,alpha:state.fillAlpha});
      }
      if(strokers.has(args?.[0])&&state.strokeAlpha>0) {
        const width=state.lineWidth*Math.sqrt(Math.abs(state.ctm[0]*state.ctm[3]-state.ctm[1]*state.ctm[2]));
        if(!parts||!Number.isFinite(width))picture=true;
        else strokes.push({parts,width,clip:state.clip,reach:state.reach,colour:state.strokeColour,alpha:state.strokeAlpha});
      }
      if(clipPending)clipTo(parts,clipPending===OPS.eoClip);
      clipPending=undefined;
    } else if(pictures.has(op))picture=true;
    else if(op===OPS.setFillRGBColor)state.colour=typeof args[0]==='string'&&/^#[\da-f]{6}$/i.test(args[0])?channels(args[0]):undefined;
    else if(op===OPS.setStrokeRGBColor)state.strokeColour=typeof args[0]==='string'&&/^#[\da-f]{6}$/i.test(args[0])?channels(args[0]):undefined;
    else if(op===OPS.setFillColorN||op===OPS.setFillTransparent)state.colour=undefined;
    else if(op===OPS.setStrokeColorN||op===OPS.setStrokeTransparent)state.strokeColour=undefined;
    else if(op===OPS.setLineWidth)state.lineWidth=args[0];
    else if(op===OPS.beginText) {state.x=state.y=state.lineX=state.lineY=0;state.tm=identity;textClip=false;}
    else if(op===OPS.endText) {if(textClip)state.clip=undefined;textClip=false;}
    else if(op===OPS.setFont) {state.fontRef=args[0];state.font=objects.has(args[0])?objects.get(args[0]):undefined;state.fontSize=args[1];}
    else if(op===OPS.setTextMatrix) {state.tm=args[0];state.x=state.y=state.lineX=state.lineY=0;}
    else if(op===OPS.setLeading)state.leading=args[0];
    else if(op===OPS.moveText||op===OPS.setLeadingMoveText) {
      if(op===OPS.setLeadingMoveText)state.leading=-args[1];
      state.x=state.lineX+=args[0];state.y=state.lineY+=args[1];
    } else if(op===OPS.nextLine) {state.x=state.lineX;state.y=state.lineY-=state.leading;}
    else if(op===OPS.setCharSpacing)state.charSpace=args[0];
    else if(op===OPS.setWordSpacing)state.wordSpace=args[0];
    else if(op===OPS.setHScale)state.hScale=args[0]/100;
    else if(op===OPS.setTextRise)state.rise=args[0];
    else if(op===OPS.setTextRenderingMode)state.mode=args[0];
    else if(op===OPS.setGState)for(const [key,value] of args[0]) {
      if(key==='ca')state.fillAlpha=value;
      if(key==='CA')state.strokeAlpha=value;
      if(key==='LW')state.lineWidth=value;
    }
    else if(op===OPS.showText) {
      draw(args[0],state.mode!==3&&state.mode!==7&&(([0,2,4,6].includes(state.mode)&&state.fillAlpha>0)||([1,2,5,6].includes(state.mode)&&state.strokeAlpha>0)));
      if(state.mode>3)textClip=true;
    }
  }
  const shown=lines.filter(line=>folded(line.text));
  for(const line of shown) {
    const middle=(line.range[0]+line.range[1])/2;
    line.anchor=[line.along[0]*middle+line.up[0]*line.height,line.along[1]*middle+line.up[1]*line.height];
  }
  return {text,visible,unknown,cut,shapes:[...shapes.values()],lines:shown,highlights:()=>picture?[]:highlighting(shown,fills,strokes,frame)};
}

// Text that fits its appearance can still be lost where the appearance lies
// beyond the edge of the page or is drawn too small to be read.
function checkPlace(shapes,{transform,page,unit}) {
  for(const {shape,area} of shapes) {
    const [a,b]=[[shape[0],shape[1]],[shape[2],shape[3]]].map(([x,y])=>[transform[0]*x+transform[2]*y,transform[1]*x+transform[3]*y]);
    const width=Math.hypot(...a),height=Math.abs(a[0]*b[1]-a[1]*b[0])/(width||1);
    const box=bounds(boxCorners(area).map(([x,y])=>place(transform,x,y)));
    if(!(width*unit>=1&&height*unit>=1)||box[0]<page[0]-.01||box[1]<page[1]-.01||box[2]>page[2]+.01||box[3]>page[3]+.01)incomplete();
  }
}

// Give labels that can look the same when the tails of their letters are cut
// off the same key.
const withoutTails=label=>label.normalize('NFD').replace(/[agopq\u0430\u043E\u0440]/g,'o').replace(/[uvy\u0443]/g,'v').replace(/[j\u0456]/g,'i');

// A list shows all its options. The stored selection appears only through the
// colour behind a line, so compare these lines with the selected labels.
function checkList(result,{labels,selected}) {
  const known=new Set(labels.map(folded)),wanted=new Set(selected.map(folded)),marked=new Set();
  const alike=new Map();
  for(const label of known){const key=withoutTails(label);alike.set(key,(alike.get(key)??0)+1);}
  if(result.unknown)incomplete();
  const highlights=result.highlights();
  for(const [i,line] of result.lines.entries()) {
    const label=folded(line.text);
    if(!known.has(label)||highlights[i]===undefined||highlights[i]&&line.cut)incomplete();
    if(highlights[i]&&line.trimmed&&alike.get(withoutTails(label))>1)incomplete();
    if(highlights[i])marked.add(label);
  }
  if(marked.size!==wanted.size||[...wanted].some(label=>!marked.has(label)))incomplete();
}

// Each top-level form is wrapped by the evaluator. Several independent
// invocations can share a scratch page without mixing their text or states.
function formResults(operators, OPS, objects) {
  const results = [];
  let depth = 0, start = 0;
  for (let index=0;index<operators.fnArray.length;index++) {
    const op=operators.fnArray[index];
    if (op === OPS.paintFormXObjectBegin) {
      if (depth++ === 0) start=index;
    } else if (op === OPS.paintFormXObjectEnd) {
      if (--depth < 0) incomplete();
      if (depth === 0) results.push(drawnText({fnArray:operators.fnArray.slice(start,index+1),argsArray:operators.argsArray.slice(start,index+1)},OPS,objects));
    }
  }
  if (depth !== 0) incomplete();
  return results;
}

export async function checkAppearanceTexts(context, checks) {
  if (!checks.length) return;
  // A reused appearance with the same effective resources has one picture,
  // even when many fields refer to it. Compare every stored value separately.
  const byStream=new Map(),groups=[];
  for (const check of checks) {
    const local=check.stream.dict.lookup(n('Resources'));
    const resources=local instanceof PDFDict?local:check.resources;
    let byResources=byStream.get(check.stream);
    if (!byResources) byStream.set(check.stream,byResources=new Map());
    let group=byResources.get(resources);
    if (!group) {group={stream:check.stream,resources,checks:[]};byResources.set(resources,group);groups.push(group);}
    group.checks.push(check);
  }
  checkResourceBudget(context,groups);
  // Share fonts and nested objects between invocations. A bounded number of
  // forms per page reduces page caches and keeps each operator list small.
  const scratch = await PDFDocument.create({updateMetadata:false});
  const copier = PDFObjectCopier.for(context,scratch.context);
  const pageSize = 32;
  for (let start=0;start<groups.length;start+=pageSize) {
    const page = scratch.addPage([600,600]);
    const xobjects = scratch.context.obj({}), commands = [];
    for (const [index,check] of groups.slice(start,start+pageSize).entries()) {
      const picture = copier.copy(check.stream).clone(scratch.context);
      picture.dict.set(n('Type'),n('XObject'));
      picture.dict.set(n('Subtype'),n('Form'));
      // A transparency group would hide the box of the appearance from PDF.js.
      picture.dict.delete(n('Group'));
      if (!(picture.dict.lookup(n('Resources')) instanceof PDFDict)) picture.dict.set(n('Resources'),copier.copy(check.resources));
      const key = n(`Picture${index}`);
      xobjects.set(key,scratch.context.register(picture));
      commands.push(`q ${key} Do Q`);
    }
    page.node.set(n('Resources'),scratch.context.obj({XObject:xobjects}));
    page.node.set(n('Contents'),scratch.context.register(scratch.context.flateStream(commands.join('\n'))));
  }
  const {getDocument,OPS} = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loading = getDocument({data:await scratch.save({updateFieldAppearances:false}),
    standardFontDataUrl:join(pdfjsRoot,'standard_fonts')+'/', cMapUrl:join(pdfjsRoot,'cmaps')+'/',
    cMapPacked:true, useSystemFonts:false, disableFontFace:true, isEvalSupported:false, stopAtErrors:true, maxImageSize:4_000_000});
  try {
    const doc = await loading.promise;
    for (let start=0;start<groups.length;start+=pageSize) {
      const page = await doc.getPage(start/pageSize+1);
      const results = formResults(await page.getOperatorList(),OPS,page.commonObjs);
      const batch = groups.slice(start,start+pageSize);
      if (results.length !== batch.length) incomplete();
      for (const [index,group] of batch.entries()) for (const check of group.checks) {
        const result=results[index];
        if (check.place) checkPlace(result.shapes,check.place);
        if (check.list) checkList(result,check.list);
        else if (check.fit && result.cut) incomplete();
        else if (check.value !== undefined && !folded(check.value)) {
          if (result.visible || result.unknown) incomplete();
        } else if (!result.visible || (check.value !== undefined && (result.unknown || !equivalent(check.value,result.text)))) incomplete();
      }
      page.cleanup();
    }
  } catch(error) {
    if (error instanceof Error && /out of memory|allocation failed/i.test(error.message)) throw error;
    incomplete();
  } finally { await loading.destroy(); }
}
