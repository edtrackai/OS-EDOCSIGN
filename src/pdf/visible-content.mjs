import { PDFArray, PDFBool, PDFDict, PDFHexString, PDFName, PDFNumber, PDFString, PDFObjectParser, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import ByteStreamModule from 'pdf-lib/cjs/core/parser/ByteStream.js';

const name = PDFName.of;
const hidden = () => { throw new Error('document_hidden_content'); };
const unreadable = () => { throw new Error('document_unreadable'); };
const invisible = 1, hiddenFlag = 2, print = 4, noView = 32, toggleNoView = 256;

export function decodeDrawing(stream) {
  const data=decodePDFRawStream(stream).decode();
  // A drawing cannot start with a zlib header. A damaged or absent filter
  // can leave compressed bytes for the renderer to interpret as operators.
  if (data.length>2 && data[0]===0x78 && (data[0]*256+data[1])%31===0) unreadable();
  return data;
}

// PDF.js clears Invisible for the annotation subtypes it implements. Keep
// those visible annotations, but do not let another reader hide them.
const visibleSubtypes = new Set([
  'Link','Text','Widget','FreeText','Line','Square','Circle','PolyLine','Polygon',
  'Caret','Ink','Highlight','Underline','Squiggly','StrikeOut','Stamp',
  'FileAttachment','RichMedia','Screen','Sound',
].map(name));

export function normaliseAnnotations(pdf, pages) {
  const removed = new Set();
  const acroForm = pdf.catalog.lookup(name('AcroForm'));
  const fields = acroForm instanceof PDFDict ? acroForm.lookup(name('Fields')) : undefined;
  if (acroForm instanceof PDFDict) acroForm.delete(name('NeedAppearances'));

  function flagsOf(annotation) {
    const value = annotation.lookup(name('F'));
    const flags = value instanceof PDFNumber ? value.asNumber() : 0;
    return Number.isInteger(flags) && flags > 0 ? flags : 0;
  }
  function normalise(annotation) {
    const flags = flagsOf(annotation), subtype = annotation.lookup(name('Subtype'));
    const popup = annotation.lookup(name('Popup'));
    if (popup instanceof PDFDict && popup.lookup(name('Subtype')) === name('Popup')) removed.add(popup);
    if (flags & (hiddenFlag | noView) || subtype === name('Popup') ||
        (flags & invisible && !visibleSubtypes.has(subtype))) {
      removed.add(annotation);
      return;
    }
    annotation.set(name('F'), PDFNumber.of(((flags | print) & ~(invisible | toggleNoView)) >>> 0));
    annotation.delete(name('Popup'));
  }
  const annotationArrays = [], pageAnnotations = new Set();
  for (const page of pages) {
    const annotations = page.node.Annots();
    if (!annotations) continue;
    if (!(annotations instanceof PDFArray)) unreadable();
    annotationArrays.push(annotations);
    for (const ref of annotations.asArray()) {
      const annotation = pdf.context.lookup(ref);
      if (!(annotation instanceof PDFDict)) continue;
      pageAnnotations.add(annotation);
      normalise(annotation);
    }
  }

  // Widgets can also be reached through the AcroForm tree, even if omitted
  // from a page's Annots. Detach hidden widgets from both entry points.
  const pending = fields instanceof PDFArray ? [fields] : [], seen = new Set(), fieldArrays = [];
  while (pending.length) {
    const array = pending.pop();
    if (seen.has(array)) continue;
    seen.add(array);
    fieldArrays.push(array);
    for (const ref of array.asArray()) {
      const field = pdf.context.lookup(ref);
      if (!(field instanceof PDFDict)) continue;
      if (field.lookup(name('Subtype')) === name('Widget')) {
        normalise(field);
        if (!removed.has(field) && !pageAnnotations.has(field)) {
          const page = pages.find(page => page.node === field.lookup(name('P')));
          if (page) {
            const annotations = page.node.Annots() ?? pdf.context.obj([]);
            page.node.set(name('Annots'), annotations);
            annotations.push(ref);
            if (!annotationArrays.includes(annotations)) annotationArrays.push(annotations);
            pageAnnotations.add(field);
          }
        }
      }
      const kids = field.lookup(name('Kids'));
      if (kids instanceof PDFArray) pending.push(kids);
    }
  }
  if (acroForm instanceof PDFDict) {
    const order = acroForm.lookup(name('CO'));
    if (order instanceof PDFArray) fieldArrays.push(order);
  }
  for (const array of [...annotationArrays, ...fieldArrays]) {
    for (let i = array.size() - 1; i >= 0; i--) {
      if (!(array.lookup(i) instanceof PDFDict) || removed.has(array.lookup(i))) array.remove(i);
    }
  }
  // Drop other links (for example an OBJR structure entry or a reply) to
  // discarded annotations before deleting their indirect objects.
  if (removed.size) {
    const objects = pdf.context.enumerateIndirectObjects();
    const pending = objects.map(([, object]) => object), visited = new Set();
    while (pending.length) {
      const object = pending.pop();
      if (visited.has(object) || removed.has(object)) continue;
      visited.add(object);
      if (object instanceof PDFRawStream) pending.push(object.dict);
      if (object instanceof PDFArray) {
        for (let i = object.size() - 1; i >= 0; i--) {
          if (removed.has(object.lookup(i))) object.remove(i);
          else pending.push(object.get(i));
        }
      }
      if (object instanceof PDFDict) {
        for (const [key, child] of object.entries()) {
          if (removed.has(pdf.context.lookup(child))) object.delete(key);
          else pending.push(child);
        }
      }
    }
    for (const [ref, object] of objects) if (removed.has(object)) pdf.context.delete(ref);
  }
}

// Only content-referenced properties are checked. InDesign, for example,
// declares a default-off Guides and Grids group without using it on a page.
const delimiter = /[\x00\t\n\f\r ()<>\[\]{}/%]/;
const namesInContent = /\/[^\x00\t\n\f\r ()<>\[\]{}/%]+/g;
const optionalTag = /\/(?:O|#4[fF])(?:C|#43)(?=[\x00\t\n\f\r ()<>\[\]{}/%]|$)/;
const backReferences = new Set(['Parent','P','Pg','StructTreeRoot','OCProperties','Popup','IRT','Dest','A','AA','Kids'].map(name));

export function createLayerCheck(pdf, hasOptionalContent, layerActions) {
  const context = pdf.context;
  const properties = pdf.catalog.lookup(name('OCProperties'));
  const config = properties instanceof PDFDict ? properties.lookup(name('D')) : undefined;
  const dictionary = config instanceof PDFDict ? config : context.obj({});
  const checkedGroups = new Set();
  const seen = new Map();
  let nestedContentBytes = 0;

  function array(value) {
    if (value === undefined) return [];
    if (!(value instanceof PDFArray)) hidden();
    return value.asArray().map(item => context.lookup(item));
  }
  let states;
  function getStates() {
    if (states) return states;
    const on = new Set(array(dictionary.lookup(name('ON'))));
    const off = new Set(array(dictionary.lookup(name('OFF'))));
    const applications = array(dictionary.lookup(name('AS')));
    const base = dictionary.lookup(name('BaseState')) ?? name('ON');
    const changed = new Set();
    for (const action of layerActions) {
      let operator;
      for (const item of array(action.lookup(name('State')))) {
        if ([name('ON'), name('OFF'), name('Toggle')].includes(item)) {
          operator = item;
          continue;
        }
        if (!operator || !(item instanceof PDFDict)) hidden();
        if (operator !== name('ON')) changed.add(item);
        if (operator !== name('OFF') && action.lookup(name('PreserveRB')) !== PDFBool.False) {
          for (const radio of array(dictionary.lookup(name('RBGroups')))) {
            const members = array(radio);
            if (members.includes(item)) for (const member of members) if (member !== item) changed.add(member);
          }
        }
      }
    }
    return states = { on, off, applications, base, changed };
  }

  function checkGroup(group) {
    if (!(group instanceof PDFDict) || group.lookup(name('Type')) !== name('OCG')) hidden();
    if (checkedGroups.has(group)) return;
    checkedGroups.add(group);
    const { on, off, applications, base, changed } = getStates();
    if (changed.has(group) || off.has(group) || (!on.has(group) && base !== name('ON'))) hidden();
    const usage = group.lookup(name('Usage'));
    if (usage !== undefined && !(usage instanceof PDFDict)) hidden();
    for (const event of ['View','Print','Export']) {
      const settings = usage?.lookup(name(event));
      if (settings !== undefined && !(settings instanceof PDFDict)) hidden();
      const state = settings?.lookup(name(event + 'State'));
      if (state !== undefined && state !== name('ON')) hidden();
    }
    for (const app of applications) {
      if (!(app instanceof PDFDict)) hidden();
      const targets = app.lookup(name('OCGs'));
      if (targets !== undefined && !array(targets).includes(group)) continue;
      const event = app.lookup(name('Event'));
      if (![name('View'), name('Print'), name('Export')].includes(event)) hidden();
      const categories = array(app.lookup(name('Category')));
      if (!categories.length) hidden();
      for (const category of categories) {
        if (!(category instanceof PDFName)) hidden();
        if ([name('View'), name('Print'), name('Export')].includes(category)) continue;
        // Zoom, language, user and other usage-based automatic states are
        // environment-dependent when their usage information is present.
        if (usage?.has(category)) hidden();
      }
    }
  }

  function expression(value, depth = 0) {
    if (depth > 100 || !(value instanceof PDFArray) || value.size() < 2) hidden();
    const operator = value.lookup(0);
    const operands = value.asArray().slice(1).map(item => {
      const resolved = context.lookup(item);
      if (resolved instanceof PDFArray) return expression(resolved, depth + 1);
      checkGroup(resolved);
      return true;
    });
    if (operator === name('And')) return operands.every(Boolean);
    if (operator === name('Or')) return operands.some(Boolean);
    if (operator === name('Not') && operands.length === 1) return !operands[0];
    hidden();
  }

  function membership(value) {
    const group = context.lookup(value);
    if (!(group instanceof PDFDict)) hidden();
    if (group.lookup(name('Type')) === name('OCG')) {
      checkGroup(group);
      return;
    }
    if (group.lookup(name('Type')) !== name('OCMD')) hidden();
    const ve = group.lookup(name('VE'));
    if (ve !== undefined) {
      if (!expression(ve)) hidden();
      return;
    }
    const groups = group.lookup(name('OCGs'));
    const members = groups instanceof PDFArray ? array(groups) : [groups];
    if (!members.length) hidden();
    for (const member of members) checkGroup(member);
    const policy = group.lookup(name('P')) ?? name('AnyOn');
    if (policy !== name('AnyOn') && policy !== name('AllOn')) hidden();
  }

  function nestedResources(resources) {
    if (!(resources instanceof PDFDict)) return false;
    function any(category, predicate) {
      const table = resources.lookup(name(category));
      return table instanceof PDFDict && table.values().some(value => predicate(context.lookup(value)));
    }
    return any('XObject', object => object instanceof PDFRawStream && object.dict.lookup(name('Subtype')) === name('Form')) ||
      any('ExtGState', object => object instanceof PDFDict && object.lookup(name('SMask')) instanceof PDFDict) ||
      any('Pattern', object => object instanceof PDFRawStream) ||
      any('Font', object => object instanceof PDFDict && object.lookup(name('Subtype')) === name('Type3'));
  }

  function scanContent(data, resources, depth = 0, trackBalance = false, validateResources = trackBalance) {
    if (depth > 100) hidden();
    const text = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('latin1');
    const checkLayers=hasOptionalContent || optionalTag.test(text) || nestedResources(resources);
    if (!checkLayers && !trackBalance && !validateResources) return;
    let balanced=true,graphics=0,textObjects=0,markedContent=0,compatibility=0;
    function balance(operator,operands) {
      if (!trackBalance) return;
      switch (operator) {
        case 'q': graphics++; break;
        case 'Q': if (--graphics<0) balanced=false; break;
        case 'BT': if (++textObjects!==1) balanced=false; break;
        case 'ET': if (--textObjects!==0) balanced=false; break;
        case 'BMC': case 'BDC': markedContent++; break;
        case 'EMC': if (--markedContent<0) balanced=false; break;
        case 'BX': compatibility++; break;
        case 'EX': if (--compatibility<0) balanced=false; break;
      }
      if (['q','Q','BT','ET','EMC','BX','EX'].includes(operator) && operands.length) balanced=false;
    }
    const parser = new PDFObjectParser(ByteStreamModule.default.of(data), context);
    function resource(category, key, strict = false) {
      const table = resources?.lookup(name(category));
      const object = key instanceof PDFName && table instanceof PDFDict?table.lookup(key):undefined;
      // A used font or drawing reference must resolve to the expected object.
      // Readers otherwise substitute a font, drop content or fail to show it.
      if (strict && category==='Font') {
        if (!(object instanceof PDFDict)) unreadable();
        const subtype=object.lookup(name('Subtype'));
        if (!(subtype instanceof PDFName)) unreadable();
        // A simple font without a descriptor needs its base font name.
        // Type 3 glyphs and composite fonts use different definitions.
        if (subtype!==name('Type3') && subtype!==name('Type0') && !object.lookup(name('FontDescriptor')) && !(object.lookup(name('BaseFont')) instanceof PDFName)) unreadable();
      }
      if (strict && category==='XObject' && (!(object instanceof PDFRawStream) || ![name('Form'),name('Image')].includes(object.dict.lookup(name('Subtype'))))) unreadable();
      if (object!==undefined) visit(object, resources, depth + 1);
    }
    let selectedFont;
    const savedFonts=[];
    const hasText=value=>(value instanceof PDFString||value instanceof PDFHexString)&&value.asBytes().length>0;
    function validateText(operator,operands) {
      if (operator==='Tf') selectedFont=operands.at(-2)??null;
      else if (operator==='q') savedFonts.push(selectedFont);
      else if (operator==='Q') selectedFont=savedFonts.pop();
      else if (selectedFont!==undefined) {
        const last=operands.at(-1);
        if ((['Tj',"'",'"'].includes(operator)&&hasText(last))||(operator==='TJ'&&last instanceof PDFArray&&last.asArray().some(hasText))) resource('Font',selectedFont,true);
      }
    }
    function marked(item) {
      if (item instanceof PDFName) {
        const props = resources?.lookup(name('Properties'));
        if (!(props instanceof PDFDict)) hidden();
        membership(props.lookup(item));
      } else membership(item);
    }
    function apply(operator, operands, strict = false) {
      const last = operands.at(-1);
      switch (operator) {
        case 'BDC': case 'DP':
          if (operands.at(-2) === name('OC')) marked(last);
          break;
        case 'Do': resource('XObject', last, strict); break;
        case 'gs': resource('ExtGState', last); break;
        case 'scn': case 'SCN': resource('Pattern', last); break;
        case 'sh': resource('Shading', last); break;
        case 'Tf': resource('Font', operands.at(-2)); break;
      }
    }
    // If an inline image has ambiguous EI markers, do not guess where its
    // binary data ends. Check every possible name/operator pair in the rest
    // of the stream rather than accidentally skipping a real layer reference.
    function ambiguousRemainder(start) {
      function operatorAt() {
        parser.skipWhitespaceAndComments();
        const offset = parser.bytes.offset();
        const match = /^[A-Za-z]+/.exec(text.slice(offset, offset + 5));
        return match && (offset + match[0].length === text.length || delimiter.test(text[offset + match[0].length]))
          ? match[0] : '';
      }
      for (const match of text.slice(start).matchAll(namesInContent)) {
        parser.bytes.moveTo(start + match.index);
        const operand = parser.parseName();
        parser.skipWhitespaceAndComments();
        if (operand === name('OC') && (parser.bytes.peek() === 47 || parser.bytes.peek() === 60)) {
          let item;
          try { item = parser.parseObject(); } catch { hidden(); }
          if (['BDC', 'DP'].includes(operatorAt())) marked(item);
        }
        apply(operatorAt(), [operand]);
        const tail = text.slice(parser.bytes.offset(), parser.bytes.offset() + 80);
        if (/^[+-]?(?:\d+\.?\d*|\.\d+)[\x00\t\n\f\r ]+Tf(?:$|[\x00\t\n\f\r ()<>\[\]{}/%])/.test(tail)) resource('Font', operand);
      }
    }
    const operands = [];
    while (!parser.bytes.done()) {
      parser.skipWhitespaceAndComments();
      if (parser.bytes.done()) break;
      const start = parser.bytes.offset(), byte = parser.bytes.peek();
      if ([47,40,60,91,43,45,46].includes(byte) || (byte >= 48 && byte <= 57)) {
        let operand;
        try { operand = parser.parseObject(); }
        catch {
          if (operands.at(-1) === name('OC')) hidden();
          if (checkLayers) ambiguousRemainder(start);
          return false;
        }
        operands.push(operand);
        if (operands.length > 2) operands.shift();
        continue;
      }
      while (!parser.bytes.done() && !delimiter.test(String.fromCharCode(parser.bytes.peek()))) parser.bytes.next();
      if (parser.bytes.offset() === start) {
        if (checkLayers) ambiguousRemainder(start);
        return false;
      }
      const operator = text.slice(start, parser.bytes.offset());
      if (operator === 'BI') {
        const remainder = text.slice(parser.bytes.offset());
        const ends = remainder.matchAll(/[\x00\t\n\f\r ]EI(?=[\x00\t\n\f\r ]|$)/g);
        const end = ends.next().value;
        if (!end || !ends.next().done) {
          if (checkLayers) ambiguousRemainder(parser.bytes.offset());
          return false;
        }
        parser.bytes.moveTo(parser.bytes.offset() + end.index + end[0].length);
      } else {
        balance(operator,operands);
        if (validateResources) validateText(operator,operands);
        if (checkLayers || (validateResources && operator==='Do')) apply(operator, operands, validateResources);
      }
      operands.length = 0;
    }
    return balanced && graphics===0 && textObjects===0 && markedContent===0 && compatibility===0 && operands.length===0;
  }

  function visit(value, resources, depth = 0, appearance = false) {
    if (depth > 100) hidden();
    const object = context.lookup(value);
    if (!(object instanceof PDFDict || object instanceof PDFArray || object instanceof PDFRawStream)) return;
    const dict = object instanceof PDFRawStream ? object.dict : object;
    if (dict instanceof PDFDict) {
      const local = dict.lookup(name('Resources'));
      if (local instanceof PDFDict) resources = local;
    }
    const key = resources ?? null;
    let contexts = seen.get(object);
    if (!contexts) seen.set(object, contexts = new Map());
    if (contexts.get(key) === true || (contexts.has(key) && !appearance)) return;
    contexts.set(key, appearance);
    if (dict instanceof PDFArray) {
      for (const child of dict.asArray()) visit(child, resources, depth + 1, appearance);
      return;
    }
    const oc = dict.lookup(name('OC'));
    if (oc !== undefined) membership(oc);
    if ([name('OCG'), name('OCMD')].includes(dict.lookup(name('Type')))) {
      membership(dict);
      return;
    }
    if (object instanceof PDFRawStream && (appearance || dict.lookup(name('Subtype')) === name('Form') || dict.has(name('PatternType')))) {
      const data = decodeDrawing(object);
      nestedContentBytes += data.length;
      if (nestedContentBytes > 64 * 1024 * 1024) unreadable();
      scanContent(data, resources, depth + 1, false, !appearance);
    }
    for (const [entry, child] of dict.entries()) {
      if (backReferences.has(entry) || [name('Resources'), name('Properties'), name('OC')].includes(entry)) continue;
      visit(child, resources, depth + 1, entry === name('CharProcs') || (appearance && !(object instanceof PDFRawStream)));
    }
  }

  function checkPage(page, data) {
    const resources = page.node.Resources();
    const oc = page.node.lookup(name('OC'));
    if (oc !== undefined) membership(oc);
    const balanced=!data.length || scanContent(data, resources, 0, true);
    const annotations = page.node.Annots();
    if (!(annotations instanceof PDFArray)) return balanced;
    for (const item of annotations.asArray()) {
      const annotation = context.lookup(item);
      if (!(annotation instanceof PDFDict)) continue;
      const optional = annotation.lookup(name('OC'));
      if (optional !== undefined) membership(optional);
      const normal = annotation.lookup(name('AP'))?.lookup(name('N'));
      if (normal instanceof PDFRawStream) visit(normal, resources, 0, true);
      else if (normal instanceof PDFDict) {
        const state = annotation.lookup(name('AS'));
        if (state instanceof PDFName && normal.has(state)) visit(normal.lookup(state), resources, 0, true);
        else for (const value of normal.values()) visit(value, resources, 0, true);
      }
    }
    return balanced;
  }

  return { checkPage };
}
