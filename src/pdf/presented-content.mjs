import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNull, PDFNumber, PDFRawStream, PDFRef, PDFString, decodePDFRawStream } from 'pdf-lib';
import { checkAppearanceTexts, complexForm } from './appearance-text.mjs';
import { createAppearanceCheck } from './appearance-operators.mjs';

const n = PDFName.of;
const incomplete = () => { throw new Error('document_incomplete_appearance'); };


function inherited(field, key) {
  const seen = new Set();
  while (field instanceof PDFDict && !seen.has(field)) {
    seen.add(field);
    if (field.has(key)) return field.lookup(key);
    field = field.lookup(n('Parent'));
  }
}

// Readers fall back to the default only when the current value is absent.
function fieldValue(field) {
  const current = inherited(field,n('V'));
  const value = current === undefined ? inherited(field,n('DV')) : current;
  const type=inherited(field,n('FT'));
  // Some unfilled forms store a name instead of a text string. The sentinel
  // has no entered text, provided there is no stored appearance to compare.
  if (type===n('Tx') && value===n('Off') && field.lookup(n('AP'))===undefined) return undefined;
  if (type !== n('Ch') || listBox(field)) return value;
  // A choice can identify its selection by option index, independently of V.
  const indices = inherited(field,n('I'));
  if (!(indices instanceof PDFArray) || !indices.size()) return value;
  if (indices.size() !== 1) incomplete();
  const index=indices.lookup(0),options=inherited(field,n('Opt'));
  if (!(index instanceof PDFNumber) || !Number.isSafeInteger(index.asNumber()) || !(options instanceof PDFArray) || index.asNumber()<0 || index.asNumber()>=options.size()) incomplete();
  const option=options.lookup(index.asNumber());
  const selected=option instanceof PDFArray?option.lookup(0):option;
  if (!(selected instanceof PDFString || selected instanceof PDFHexString)) incomplete();
  if (hasValue(value,n('Ch'))) {
    const stored=value instanceof PDFArray&&value.size()===1?value.lookup(0):value;
    if (!(stored instanceof PDFString || stored instanceof PDFHexString) || stored.decodeText()!==selected.decodeText()) incomplete();
  }
  return selected;
}

function listBox(field) {
  const flags=inherited(field,n('Ff'));
  return inherited(field,n('FT'))===n('Ch') && !(flags instanceof PDFNumber && (flags.asNumber() & 131072));
}

function listSelection(field,stored) {
  const string=value=>{
    if (!(value instanceof PDFString || value instanceof PDFHexString)) incomplete();
    return value.decodeText();
  };
  const options=inherited(field,n('Opt')), labels=[], exports=[];
  if (options instanceof PDFArray) for(let i=0;i<options.size();i++) {
    const option=options.lookup(i);
    if (option instanceof PDFArray) {
      if(option.size()!==2) incomplete();
      exports.push(string(option.lookup(0)));labels.push(string(option.lookup(1)));
    } else {const label=string(option);exports.push(label);labels.push(label);}
  }
  const values=stored instanceof PDFArray?stored.asArray().map((_,i)=>string(stored.lookup(i))):hasValue(stored,n('Ch'))?[string(stored)]:[];
  const selected=values.map(value=>exports.indexOf(value));
  if(selected.some(index=>index<0) || new Set(selected).size!==selected.length) incomplete();
  const indices=inherited(field,n('I'));
  if(indices!==undefined && indices!==PDFNull) {
    if(!(indices instanceof PDFArray)||indices.size()!==selected.length) incomplete();
    const indexed=new Set();
    for(let i=0;i<indices.size();i++) {
      const index=indices.lookup(i);
      if(!(index instanceof PDFNumber)||!selected.includes(index.asNumber())||indexed.has(index.asNumber())) incomplete();
      indexed.add(index.asNumber());
    }
  }
  return {labels,selected:selected.map(index=>labels[index])};
}

function hasValue(value, fieldType) {
  if (value === undefined || value === PDFNull || (value === n('Off') && fieldType === n('Btn'))) return false;
  if (value instanceof PDFString || value instanceof PDFHexString) return /[^\s\p{White_Space}]/u.test(value.decodeText());
  if (value instanceof PDFArray) return value.asArray().some((_, i) => hasValue(value.lookup(i), fieldType));
  return true;
}

// Choice fields may store an export value while displaying its label. A list
// containing several selected values has no reliable text-only comparison.
function displayValue(field, stored) {
  if (stored instanceof PDFArray) {
    if (stored.size() !== 1) incomplete();
    stored = stored.lookup(0);
  }
  if (!(stored instanceof PDFString || stored instanceof PDFHexString)) incomplete();
  const value = stored.decodeText();
  const options = inherited(field,n('Opt'));
  if (options instanceof PDFArray) for (let i=0;i<options.size();i++) {
    const option=options.lookup(i);
    if (!(option instanceof PDFArray) || option.size() !== 2) continue;
    const key=option.lookup(0),label=option.lookup(1);
    if ((key instanceof PDFString || key instanceof PDFHexString) && key.decodeText() === value) {
      if (!(label instanceof PDFString || label instanceof PDFHexString)) incomplete();
      return label.decodeText();
    }
  }
  return value;
}

function buttonValue(value) {
  if (value === undefined || value === PDFNull) return undefined;
  if (!(value instanceof PDFName || value instanceof PDFString || value instanceof PDFHexString)) incomplete();
  const text = value.decodeText();
  return value === n('Off') || !/[^\s\p{White_Space}]/u.test(text) ? undefined : text;
}

function pushButton(field) {
  const flags = inherited(field,n('Ff'));
  return flags instanceof PDFNumber && !!(flags.asNumber() & 65536);
}

function buttonField(widget) {
  const parent = widget.lookup(n('Parent'));
  // A widget with its own partial field name is a merged terminal field.
  return widget.has(n('T')) || !(parent instanceof PDFDict) ? widget : parent;
}

function checkButtons(pdf, pages, textChecks, possibleText) {
  const groups = new Map(), draws = createAppearanceCheck(pdf.context,true);
  for (const page of pages) for (const ref of page.node.Annots()?.asArray() ?? []) {
    const widget = pdf.context.lookup(ref);
    if (!(widget instanceof PDFDict) || widget.lookup(n('Subtype')) !== n('Widget') ||
        inherited(widget,n('FT')) !== n('Btn') || pushButton(widget)) continue;
    const field = buttonField(widget), rawStored = fieldValue(field);
    let group = groups.get(field);
    if (!group) groups.set(field, group = { stored:buttonValue(rawStored), hasStored:rawStored !== undefined, widgets: [] });
    const value = buttonValue(fieldValue(widget));
    if (value !== undefined && (group.hasStored || group.stored !== undefined) && value !== group.stored) incomplete();
    if (value !== undefined) group.stored = value;
    const state = widget.lookup(n('AS'));
    if (state !== undefined && state !== PDFNull && !(state instanceof PDFName)) incomplete();
    group.widgets.push({ widget, state:buttonValue(state), value, resources:page.node.Resources() });
  }
  for (const {stored,widgets} of groups.values()) {
    let matching = false;
    for (const {widget,state,value,resources} of widgets) {
      if (state === undefined) continue;
      if (stored === undefined || state !== stored || value !== stored) incomplete();
      const picture = appearance(widget);
      if (!(picture instanceof PDFRawStream)) incomplete();
      if (!draws(picture,resources)) {
        if (!possibleText(picture,resources)) incomplete();
        textChecks.push({stream:picture,resources:resources ?? pdf.context.obj({})});
      }
      const rect = rectangle(numbers(widget,'Rect',4));
      const bbox = rectangle(numbers(picture.dict,'BBox',4,[0,0,rect[2]-rect[0],rect[3]-rect[1]]));
      const [a,b,c,d] = numbers(picture.dict,'Matrix',6,[1,0,0,1,0,0]);
      if (rect[0] === rect[2] || rect[1] === rect[3] || bbox[0] === bbox[2] || bbox[1] === bbox[3] || a*d-b*c === 0) incomplete();
      matching = true;
    }
    if (stored !== undefined && !matching) incomplete();
  }
}

function numbers(dict, key, size, fallback) {
  const array = dict.lookup(n(key));
  if (array === undefined && fallback) return fallback;
  if (!(array instanceof PDFArray) || array.size() !== size) incomplete();
  const values = array.asArray().map((_, i) => array.lookup(i));
  if (values.some(value => !(value instanceof PDFNumber) || !Number.isFinite(value.asNumber()))) incomplete();
  return values.map(value => value.asNumber());
}

function rectangle(values) {
  const [x,y,X,Y] = values;
  return [Math.min(x,X),Math.min(y,Y),Math.max(x,X),Math.max(y,Y)];
}

function appearance(annotation) {
  const ap = annotation.lookup(n('AP'));
  const normal = ap instanceof PDFDict ? ap.lookup(n('N')) : undefined;
  if (normal instanceof PDFRawStream) return normal;
  const state = annotation.lookup(n('AS'));
  if (normal instanceof PDFDict) {
    if (state instanceof PDFName) return normal.lookup(state);
    if (inherited(annotation,n('FT')) === n('Btn') && !pushButton(annotation) && buttonValue(fieldValue(annotation)) === undefined) return normal.lookup(n('Off'));
  }
}

function destination(value) {
  return value instanceof PDFArray || value instanceof PDFName || value instanceof PDFString || value instanceof PDFHexString;
}

function linkAction(annotation) {
  const action = annotation.lookup(n('A'));
  if (action instanceof PDFDict) {
    const type = action.lookup(n('S'));
    const uri = action.lookup(n('URI'));
    if (type === n('URI') && (uri instanceof PDFString || uri instanceof PDFHexString)) {
      return { S: 'URI', URI: uri };
    }
    const dest = action.lookup(n('D'));
    if (type === n('GoTo') && destination(dest)) return { S: 'GoTo', D: action.get(n('D')) };
  }
}

const emptyPictures = new WeakMap();
function emptyAppearance(stream) {
  if (emptyPictures.has(stream)) return emptyPictures.get(stream);
  const data = Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
  const empty=/^\s*(?:q\s+Q\s*)*$/.test(data);
  emptyPictures.set(stream,empty);
  return empty;
}

// Map the box of an appearance to the rectangle of its annotation. Return
// undefined when either has no area.
function placement(annotation, stream) {
  const rect = rectangle(numbers(annotation, 'Rect', 4));
  const bbox = rectangle(numbers(stream.dict, 'BBox', 4, [0,0,rect[2]-rect[0],rect[3]-rect[1]]));
  const matrix = numbers(stream.dict, 'Matrix', 6, [1,0,0,1,0,0]);
  const [a,b,c,d,e,f] = matrix;
  const corners = [[bbox[0],bbox[1]],[bbox[0],bbox[3]],[bbox[2],bbox[1]],[bbox[2],bbox[3]]]
    .map(([x,y]) => [a*x+c*y+e,b*x+d*y+f]);
  const minX = Math.min(...corners.map(p=>p[0])), maxX = Math.max(...corners.map(p=>p[0]));
  const minY = Math.min(...corners.map(p=>p[1])), maxY = Math.max(...corners.map(p=>p[1]));
  if (rect[0] === rect[2] || rect[1] === rect[3]) return {bbox,matrix};
  if (minX === maxX || minY === maxY) {
    // Some links have an intentionally empty, zero-sized appearance.
    if (emptyAppearance(stream)) return {bbox,matrix};
    incomplete();
  }
  const sx = (rect[2]-rect[0])/(maxX-minX), sy = (rect[3]-rect[1])/(maxY-minY);
  const transform = [sx,0,0,sy,rect[0]-minX*sx,rect[1]-minY*sy];
  if (!transform.every(Number.isFinite)) incomplete();
  return {bbox,matrix,transform};
}

// The visible part of the page, and where the text of an appearance lies on it.
function textPlace(page, annotation, stream) {
  const {matrix:[a,b,c,d,e,f],transform} = placement(annotation,stream);
  const [crop,media] = [page.getCropBox(),page.getMediaBox()].map(({x,y,width,height})=>rectangle([x,y,x+width,y+height]));
  const visible = [Math.max(crop[0],media[0]),Math.max(crop[1],media[1]),Math.min(crop[2],media[2]),Math.min(crop[3],media[3])];
  const [sx,,,sy,x,y] = transform ?? [0,0,0,0,0,0];
  const unit = page.node.lookup(n('UserUnit'));
  return {page:visible,unit:unit instanceof PDFNumber?unit.asNumber():1,transform:[sx*a,sy*b,sx*c,sy*d,sx*e+x,sy*f+y]};
}

function drawAppearance(pdf, page, annotation, stream, resources, shared) {
  const context = pdf.context;
  const {bbox,transform} = placement(annotation,stream);
  if (!transform) return;
  // A normal appearance is a form XObject. Preserve its own resources,
  // transparency group, matrix and graphics state.
  const reusable=stream.dict.has(n('BBox')) && stream.dict.has(n('Resources'));
  let ref=reusable?shared.get(stream):undefined;
  if (!ref) {
    const form = stream.clone(context);
    form.dict.set(n('Type'), n('XObject'));
    form.dict.set(n('Subtype'), n('Form'));
    form.dict.set(n('BBox'), context.obj(bbox));
    if (!form.dict.has(n('Resources'))) form.dict.set(n('Resources'), resources);
    ref=context.register(form);
    if (reusable) shared.set(stream,ref);
  }
  const key = page.node.newXObject('Appearance', ref);
  const format = values => values.map(value => PDFNumber.of(value).toString()).join(' ');
  page.node.addContentStream(context.register(context.flateStream(
    `q ${format(transform)} cm ${key} Do Q`
  )));
}

// Preserve explicit decoration when there is no stored appearance. Draw only
// colours specified by the document, without inventing a viewer highlight.
function drawEmptyWidgetDecoration(pdf, page, widget) {
  const style=widget.lookup(n('MK'));
  if (!(style instanceof PDFDict)) return;
  const color=(key,stroke)=>{
    const array=style.lookup(n(key));
    if (!(array instanceof PDFArray) || ![1,3,4].includes(array.size())) return;
    const components=array.asArray().map((_,i)=>array.lookup(i));
    if (components.some(value=>!(value instanceof PDFNumber)||!Number.isFinite(value.asNumber())||value.asNumber()<0||value.asNumber()>1)) return;
    const operator={1:stroke?'G':'g',3:stroke?'RG':'rg',4:stroke?'K':'k'}[components.length];
    return components.map(value=>value.toString()).join(' ')+' '+operator;
  };
  const background=color('BG',false),border=color('BC',true);
  if (!background && !border) return;
  const [x,y,X,Y]=rectangle(numbers(widget,'Rect',4));
  const width=X-x,height=Y-y;
  if (!Number.isFinite(width)||!Number.isFinite(height)||!width||!height) return;
  const format=values=>values.map(value=>PDFNumber.of(value).toString()).join(' ');
  const borderStyle=widget.lookup(n('BS')),legacyBorder=widget.lookup(n('Border'));
  const storedWidth=borderStyle instanceof PDFDict?borderStyle.lookup(n('W')):legacyBorder instanceof PDFArray?legacyBorder.lookup(2):undefined;
  const lineWidth=Math.min(width,height,storedWidth instanceof PDFNumber?storedWidth.asNumber():1);
  const commands=['q'];
  if (background) commands.push(background,`${format([x,y,width,height])} re f`);
  if (border && Number.isFinite(lineWidth) && lineWidth>0) {
    const inset=lineWidth/2;
    commands.push(border,`${format([lineWidth])} w`);
    if (borderStyle instanceof PDFDict && borderStyle.lookup(n('S'))===n('U')) commands.push(`${format([x,y+inset])} m ${format([X,y+inset])} l S`);
    else commands.push(`${format([x+inset,y+inset,width-lineWidth,height-lineWidth])} re S`);
  }
  commands.push('Q');
  page.node.addContentStream(pdf.context.register(pdf.context.flateStream(commands.join('\n'))));
}

export async function flattenAnnotations(pdf, pages) {
  const context = pdf.context;
  const textChecks = [], shared = new WeakMap();
  let totalText = 0;
  const possibleText = createAppearanceCheck(context,false,true);
  const possibleContent = createAppearanceCheck(context,false,true,true);
  checkButtons(pdf,pages,textChecks,possibleText);
  const discarded = new Set();
  const acroForm = pdf.catalog.lookup(n('AcroForm'));
  const fields = acroForm instanceof PDFDict ? acroForm.lookup(n('Fields')) : undefined;
  const known = new Set();
  for (const page of pages) for (const ref of page.node.Annots()?.asArray() ?? []) known.add(context.lookup(ref));
  // PDF.js also looks for orphan widgets in the field tree.
  const pending = fields instanceof PDFArray ? fields.asArray() : [];
  while (pending.length) {
    const ref = pending.pop(), field = context.lookup(ref);
    if (!(field instanceof PDFDict) || discarded.has(field)) continue;
    discarded.add(field);
    const kids = field.lookup(n('Kids'));
    if (kids instanceof PDFArray) pending.push(...kids.asArray());
    if (field.lookup(n('Subtype')) !== n('Widget') || known.has(field)) continue;
    const fieldType = inherited(field,n('FT'));
    if (fieldType === n('Btn') ? !pushButton(field) && (buttonValue(fieldValue(field)) !== undefined || buttonValue(field.lookup(n('AS'))) !== undefined) : hasValue(fieldValue(field),fieldType)) incomplete();
    const stream=appearance(field);
    if (stream instanceof PDFRawStream && possibleContent(stream,context.obj({}))) incomplete();
  }
  for (const page of pages) {
    const annotations = page.node.Annots();
    if (!(annotations instanceof PDFArray)) continue;
    const links = [];
    const resources = page.node.Resources() ?? context.obj({});
    // Do not mutate inherited/shared resource dictionaries.
    page.node.set(n('Resources'), resources.clone());
    const xobjects = resources.lookup(n('XObject'));
    if (xobjects instanceof PDFDict) page.node.Resources().set(n('XObject'), xobjects.clone());
    for (const ref of annotations.asArray()) {
      const annotation = context.lookup(ref);
      if (!(annotation instanceof PDFDict)) continue;
      const type = annotation.lookup(n('Subtype'));
      const fieldType = inherited(annotation,n('FT'));
      const stored = type === n('Widget') ? fieldValue(annotation) : undefined;
      if (stored instanceof PDFString || stored instanceof PDFHexString) {
        const length = stored.decodeText().length;
        totalText += length;
        if (length > 16_384 || totalText > 1_000_000) complexForm();
      }
      const list=type===n('Widget')&&listBox(annotation)?listSelection(annotation,stored):undefined;
      const value = type === n('Widget') && fieldType !== n('Btn') && hasValue(stored,fieldType);
      const stream = appearance(annotation);
      // Flatten stored content; reader-generated empty-field decoration and
      // signature placeholders are not part of the presented document.
      if (value && (!(stream instanceof PDFRawStream) || emptyAppearance(stream))) incomplete();
      if (list) {
        if(stream instanceof PDFRawStream && (value||possibleText(stream,resources))) textChecks.push({stream,resources,list,...(value?{place:textPlace(page,annotation,stream)}:{})});
      } else if (value && [n('Tx'), n('Ch')].includes(fieldType)) {
        if (fieldType === n('Tx') && !(stored instanceof PDFString || stored instanceof PDFHexString)) incomplete();
        textChecks.push({stream,resources,value:fieldType === n('Tx') ? stored.decodeText() : displayValue(annotation,stored),fit:true,place:textPlace(page,annotation,stream)});
      } else if (type === n('Widget') && [n('Tx'),n('Ch')].includes(fieldType) && (stored instanceof PDFString || stored instanceof PDFHexString) && stream instanceof PDFRawStream && possibleText(stream,resources)) {
        // A cleared field must not retain a stale visible value.
        textChecks.push({stream,resources,value:stored.decodeText()});
      }
      if (stream instanceof PDFRawStream) drawAppearance(pdf,page,annotation,stream,resources,shared);
      else if (type === n('Widget')) drawEmptyWidgetDecoration(pdf,page,annotation);
      else if (type !== n('Link') && type !== n('Popup') && type !== n('FileAttachment')) incomplete();
      if (type === n('Link')) {
        const action = linkAction(annotation), dest = annotation.lookup(n('Dest'));
        if (action || destination(dest)) {
          const link = context.obj({ Type:'Annot', Subtype:'Link', Rect:annotation.get(n('Rect')), F:4, Border:[0,0,0] });
          if (action) link.set(n('A'), context.obj(action));
          else link.set(n('Dest'), annotation.get(n('Dest')));
          links.push(context.register(link));
        }
      }
      discarded.add(annotation);
    }
    page.node.set(n('Annots'), context.obj(links));
  }
  await checkAppearanceTexts(context,textChecks);
  pdf.catalog.delete(n('AcroForm'));
  if (acroForm instanceof PDFDict) discarded.add(acroForm);
  return discarded;
}

// Drop non-page actions and attachments, and remove objects that can no longer
// be reached from the document catalog or trailer.
export function stripUnpresented(pdf, discarded) {
  const context = pdf.context;
  const open = pdf.catalog.lookup(n('OpenAction'));
  if (open instanceof PDFDict) {
    if (open.lookup(n('S')) === n('GoTo') && destination(open.lookup(n('D')))) {
      pdf.catalog.set(n('OpenAction'), open.get(n('D')));
    } else pdf.catalog.delete(n('OpenAction'));
  } else if (!destination(open)) pdf.catalog.delete(n('OpenAction'));
  const names = pdf.catalog.lookup(n('Names'));
  if (names instanceof PDFDict) names.delete(n('EmbeddedFiles'));
  const pending = Object.values(context.trailerInfo), visited = new Set(), refs = new Set();
  while (pending.length) {
    const raw = pending.pop(), object = context.lookup(raw);
    if (raw instanceof PDFRef) refs.add(raw);
    if (visited.has(object) || discarded.has(object)) continue;
    visited.add(object);
    const dict = object instanceof PDFRawStream ? object.dict : object;
    if (dict instanceof PDFDict) {
      if (dict === pdf.catalog || [n('Page'), n('Annot')].includes(dict.lookup(n('Type')))) dict.delete(n('AA'));
      const action = dict.lookup(n('A'));
      if (action instanceof PDFDict && action.has(n('S')) && dict.lookup(n('Subtype')) !== n('Link')) dict.delete(n('A'));
      if (dict.lookup(n('AF')) instanceof PDFArray) dict.delete(n('AF'));
      if (dict.lookup(n('Subtype')) === n('Image')) dict.delete(n('Alternates'));
      if (dict.lookup(n('Type')) === n('Filespec') || (dict.has(n('EF')) && (dict.has(n('F')) || dict.has(n('UF'))))) dict.delete(n('EF'));
      for (const [key,child] of dict.entries()) {
        const target = context.lookup(child);
        if (discarded.has(target) || target instanceof PDFRawStream && target.dict.lookup(n('Type')) === n('EmbeddedFile')) dict.delete(key);
        else pending.push(child);
      }
    } else if (object instanceof PDFArray) {
      for (let i=object.size()-1;i>=0;i--) {
        const target = object.lookup(i);
        if (discarded.has(target) || target instanceof PDFRawStream && target.dict.lookup(n('Type')) === n('EmbeddedFile')) object.remove(i);
        else pending.push(object.get(i));
      }
    }
  }
  for (const [ref,object] of context.enumerateIndirectObjects()) if (!refs.has(ref) || discarded.has(object)) context.delete(ref);
}
