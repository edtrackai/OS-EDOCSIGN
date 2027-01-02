import { drawnSignatureLimits } from './signature-ink.mjs';
import { boxFits, boxIssue } from './placement-check.mjs';
import { parentPort, workerData } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { deflateSync, inflateSync, crc32 } from 'node:zlib';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFNull, PDFRawStream, PDFInvalidObject, PDFNumber, PDFObjectParser, PDFParser, PDFRef, PDFHexString, PDFString, degrees, decodePDFRawStream, PDFImage, PngEmbedder, BlendMode } from 'pdf-lib';
import ObjectStreamModule from 'pdf-lib/cjs/core/parser/PDFObjectStreamParser.js';
import DecodeStreamModule from 'pdf-lib/cjs/core/streams/DecodeStream.js';
import KeywordsModule from 'pdf-lib/cjs/core/syntax/Keywords.js';
import { normaliseAnnotations, createLayerCheck, decodeDrawing } from './visible-content.mjs';
import { flattenAnnotations, stripUnpresented } from './presented-content.mjs';
import { complexForm } from './appearance-text.mjs';

const { operation, bytes, input, limits, supportedCharacters } = workerData;
// Only sealing and the certificate lay out text here. Avoid loading the font library in workers
// which will never use it.
const { printable:formatText, typedSignatureSupported, formatDate, layoutText } = operation==='seal' || operation==='certificate' ? await import('./font-text.mjs') : {};
const supported = new Set(supportedCharacters);
const name = PDFName.of;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const refuse = (code, issues) => { const error = new Error(code); if (issues) error.issues = issues; throw error; };
const unreadable = () => refuse('document_unreadable');

// The parser expands compressed object streams into ArrayBuffers outside V8's heap limit.
const decodePrototype = DecodeStreamModule.default.prototype;
const ensureBuffer = decodePrototype.ensureBuffer;
let decodedBudget = 64 * 1024 * 1024;
decodePrototype.ensureBuffer = function (requested) {
  if (!Number.isSafeInteger(requested) || requested > 32 * 1024 * 1024) unreadable();
  if (requested > this.buffer.length) {
    const allocation = Math.max(this.minBufferLength, 2 ** Math.ceil(Math.log2(requested)));
    decodedBudget -= allocation;
    if (decodedBudget < 0) unreadable();
  }
  return ensureBuffer.call(this, requested);
};

// Read only the cross-reference dictionaries, without expanding encrypted
// object streams. Never infer encryption from a token in page or stream data.
function hasEncryptionTrailer() {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = buffer.lastIndexOf('startxref');
  if (start < 0) return false;
  const match = /^startxref[\x00\t\n\f\r ]+(\d+)[\x00\t\n\f\r ]+%%EOF[\x00\t\n\f\r ]*$/.exec(buffer.toString('latin1', start));
  if (!match) return false;
  const pending = [Number(match[1])], seen = new Set();
  const parser = PDFParser.forBytesWithOptions(bytes, Infinity, true);
  while (pending.length && seen.size < 100) {
    const offset = pending.pop();
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= bytes.length || seen.has(offset)) continue;
    seen.add(offset);
    parser.bytes.moveTo(offset);
    try {
      parser.skipWhitespaceAndComments();
      let dict;
      if (parser.maybeParseCrossRefSection()) {
        parser.skipWhitespaceAndComments();
        const position = parser.bytes.offset();
        if (buffer.toString('latin1', position, position + 7) !== 'trailer') continue;
        parser.bytes.moveTo(position + 7);
        parser.skipWhitespaceAndComments();
        dict = parser.parseDict();
      } else {
        parser.parseIndirectObjectHeader();
        parser.skipWhitespaceAndComments();
        dict = parser.parseDict();
        if (dict.get(name('Type')) !== name('XRef')) continue;
      }
      if (dict.has(name('Encrypt'))) return true;
      for (const key of ['Prev', 'XRefStm']) {
        const next = dict.get(name(key));
        if (next instanceof PDFNumber) pending.push(next.asNumber());
      }
    } catch {
      // A malformed cross-reference is not proof of encryption.
    }
  }
  return false;
}

// Track actual parsed object definitions, ignoring lookalike text and stream data.
// Multiple definitions are safe only when linked revisions identify each one and
// the latest cross-reference agrees with the parser's final definition.
async function loadUnambiguous() {
  const definitions = new Map();
  let current;
  const parse = PDFParser.prototype.parseIndirectObject;
  const parseNumberOrRef=PDFObjectParser.prototype.parseNumberOrRef;
  PDFObjectParser.prototype.parseNumberOrRef=function() {
    const start=this.bytes.offset(),value=parseNumberOrRef.call(this);
    if (value instanceof PDFRef) {
      const token=Buffer.from(this.bytes.slice(start,this.bytes.offset())).toString('latin1');
      // The regular tokens of an indirect reference require separators. A
      // permissive parse here can make another viewer resolve a different object.
      if (!/^\+?\d+(?:[\x00\t\n\f\r ]|%[^\r\n]*(?:\r\n|\r|\n))+\d+(?:[\x00\t\n\f\r ]|%[^\r\n]*(?:\r\n|\r|\n))+R$/.test(token)) unreadable();
      if (!this.bytes.done() && !/[\x00\t\n\f\r ()<>\[\]{}/%]/.test(String.fromCharCode(this.bytes.peek()))) unreadable();
    }
    return value;
  };
  const parseOffsets = ObjectStreamModule.default.prototype.parseOffsetsAndObjectNumbers;
  const parseStream = ObjectStreamModule.default.forStream;
  ObjectStreamModule.default.forStream = function (stream, ...args) {
    checkStream(stream,true);
    return parseStream.call(this, stream, ...args);
  };
  function record(ref, location) {
    const list = definitions.get(ref.objectNumber) ?? [];
    list.push({ ref, ...location }); definitions.set(ref.objectNumber, list);
  }
  PDFParser.prototype.parseIndirectObject = async function () {
    const offset = this.bytes.offset();
    const ref = this.parseIndirectObjectHeader();
    this.bytes.moveTo(offset);
    current = { ref, offset };
    record(ref, { offset });
    // The parser otherwise continues when an indirect object's closing marker
    // is missing. Readers can then recover the following bytes differently.
    const matchKeyword=this.matchKeyword,hadOwn=Object.hasOwn(this,'matchKeyword');
    this.matchKeyword=function(keyword) {
      const matched=matchKeyword.call(this,keyword);
      if (keyword===KeywordsModule.Keywords.endobj && !matched) unreadable();
      return matched;
    };
    try { return await parse.call(this); } finally {
      if (hadOwn) this.matchKeyword=matchKeyword;
      else delete this.matchKeyword;
      current = undefined;
    }
  };
  ObjectStreamModule.default.prototype.parseOffsetsAndObjectNumbers = function () {
    const entries = parseOffsets.call(this);
    if (current) for (const [index, entry] of entries.entries()) record(PDFRef.of(entry.objectNumber, 0), { offset: current.offset, stream: current.ref.objectNumber, index });
    return entries;
  };
  let pdf;
  try {
    pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: true });
    checkRevisions(definitions,pdf);
  } finally {
    PDFParser.prototype.parseIndirectObject = parse;
    PDFObjectParser.prototype.parseNumberOrRef = parseNumberOrRef;
    ObjectStreamModule.default.prototype.parseOffsetsAndObjectNumbers = parseOffsets;
    ObjectStreamModule.default.forStream = parseStream;
  }
  return pdf;
}

// Cross-reference streams often use a PNG predictor. pdf-lib's xref parser
// reads the inflated bytes directly, so it cannot establish these offsets.
function xrefEntries(stream) {
  checkStream(stream,true);
  const dict = stream.dict;
  const readNumbers = key => {
    const array = dict.lookup(name(key));
    if (!(array instanceof PDFArray)) unreadable();
    return array.asArray().map(value => {
      if (!(value instanceof PDFNumber) || !Number.isSafeInteger(value.asNumber()) || value.asNumber()<0) unreadable();
      return value.asNumber();
    });
  };
  const widths=readNumbers('W'), rowSize=widths.reduce((a,b)=>a+b,0);
  if(widths.length!==3 || widths.some(width=>width>8) || !rowSize) unreadable();
  const size=dict.lookup(name('Size'));
  const ranges=dict.has(name('Index'))?readNumbers('Index'):[0,size instanceof PDFNumber?size.asNumber():NaN];
  if(ranges.length%2 || ranges.some(value=>!Number.isSafeInteger(value)||value<0)) unreadable();
  const count=ranges.reduce((sum,value,index)=>index%2?sum+value:sum,0);
  if (!Number.isSafeInteger(count)||count>100_000) unreadable();
  let data=Buffer.from(decodePDFRawStream(stream).decode());
  let parms=dict.lookup(name('DecodeParms'));
  if(parms instanceof PDFArray) { if(parms.size()!==1) unreadable(); parms=parms.lookup(0); }
  const parameter=(key,fallback)=>{const value=parms instanceof PDFDict?parms.lookup(name(key)):undefined;return value===undefined?fallback:value instanceof PDFNumber?value.asNumber():NaN;};
  const predictor=parameter('Predictor',1);
  if(predictor!==1) {
    if(parameter('Columns',1)!==rowSize || parameter('Colors',1)!==1 || parameter('BitsPerComponent',8)!==8) unreadable();
    if(predictor===2) {
      if(data.length!==count*rowSize) unreadable();
      for(let offset=0;offset<data.length;offset+=rowSize) for(let i=1;i<rowSize;i++) data[offset+i]+=data[offset+i-1];
    } else if(predictor>=10 && predictor<=15) {
      if(data.length!==count*(rowSize+1)) unreadable();
      const decoded=Buffer.alloc(count*rowSize);
      let previous;
      for(let index=0;index<count;index++) {
        const offset=index*(rowSize+1), filter=data[offset], row=data.subarray(offset+1,offset+1+rowSize);
        if(filter>4) unreadable();
        unfilter(row,previous,filter,1); decoded.set(row,index*rowSize);previous=row;
      }
      data=decoded;
    } else unreadable();
  }
  if(!Number.isSafeInteger(count*rowSize) || data.length!==count*rowSize) unreadable();
  const entries=[];
  let position=0;
  function read(width) {
    let value=0;
    for(let i=0;i<width;i++) value=value*256+data[position++];
    if(!Number.isSafeInteger(value)) unreadable();
    return value;
  }
  for(let r=0;r<ranges.length;r+=2) for(let i=0;i<ranges[r+1];i++) {
    const type=widths[0]?read(widths[0]):1, offset=read(widths[1]), generation=read(widths[2]);
    if(type>2) unreadable();
    entries.push({ref:PDFRef.of(ranges[r]+i,generation),offset,deleted:type===0,inObjectStream:type===2});
  }
  return entries;
}

function checkRevisions(definitions,pdf) {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const duplicates=[...definitions.values()].filter(list=>list.length>1);
  const start=buffer.lastIndexOf('startxref');
  if (start<0) unreadable();
  const match=/^startxref[\x00\t\n\f\r ]+(\d+)[\x00\t\n\f\r ]+%%EOF/.exec(buffer.toString('latin1',start,Math.min(buffer.length,start+128)));
  if (!match) unreadable();
  if (duplicates.length && /[^\x00\t\n\f\r ]/.test(buffer.toString('latin1',start+match[0].length))) unreadable();
  const parser = PDFParser.forBytesWithOptions(bytes, Infinity, true);
  const current = new Map(), visited = new Set();
  function validOffset(offset) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= bytes.length || visited.has(offset) || visited.size >= 100) unreadable();
    visited.add(offset);
    parser.bytes.moveTo(offset);
  }
  function streamTable() {
    parser.parseIndirectObjectHeader(); parser.skipWhitespaceAndComments();
    const stream = parser.parseObject();
    if (!(stream instanceof PDFRawStream) || stream.dict.lookup(name('Type')) !== name('XRef')) unreadable();
    return { dict: stream.dict, entries: xrefEntries(stream) };
  }
  function tableOf(entries) {
    const table = new Map();
    for (const entry of entries) {
      const number = entry.ref.objectNumber;
      if (table.has(number)) unreadable();
      table.set(number, entry);
    }
    return table;
  }
  function agrees(a,b) {
    return !!a.deleted === !!b.deleted && !!a.inObjectStream === !!b.inObjectStream && a.offset === b.offset && a.ref.generationNumber === b.ref.generationNumber;
  }
  let offset = Number(match[1]), root;
  while (offset !== undefined) {
    validOffset(offset);
    let dict, entries;
    const section = parser.maybeParseCrossRefSection();
    if (section) {
      // Numeric recovery can accept a malformed fixed-width xref entry, even
      // when other readers cannot read its generation number or entry type.
      const lines=buffer.toString('latin1',offset,parser.bytes.offset()).split(/\r\n|\r|\n/).filter(line=>line.trim());
      if (lines.shift()?.trim()!=='xref') unreadable();
      let remaining=0;
      for (const line of lines) {
        if (!remaining) {
          const header=/^[ \t]*\d+[ \t]+(\d+)[ \t]*$/.exec(line);
          if (!header || !Number.isSafeInteger(remaining=Number(header[1])) || remaining>100_000) unreadable();
        } else {
          if (!/^\d{10} \d{5} [nf] ?$/.test(line)) unreadable();
          remaining--;
        }
      }
      if (remaining) unreadable();
      if (section.subsections.reduce((count,subsection)=>count+subsection.length,0)>100_000) unreadable();
      entries = section.subsections.flat();
      parser.skipWhitespaceAndComments();
      if (buffer.toString('latin1', parser.bytes.offset(), parser.bytes.offset()+7) !== 'trailer') unreadable();
      parser.bytes.moveTo(parser.bytes.offset()+7); parser.skipWhitespaceAndComments();
      dict = parser.parseDict();
    } else ({dict,entries} = streamTable());
    // Every revision declares the size of its cross-reference space.
    const size=dict.get(name('Size'));
    if (!(size instanceof PDFNumber) || !Number.isSafeInteger(size.asNumber()) || size.asNumber()<=0 || entries.some(entry=>entry.ref.objectNumber>=size.asNumber())) unreadable();
    const specifiedRoot=dict.get(name('Root'));
    if (root === undefined && specifiedRoot !== undefined) root=specifiedRoot;
    const table = tableOf(entries);
    const supplement = dict.get(name('XRefStm'));
    if (supplement !== undefined) {
      if (!(supplement instanceof PDFNumber)) unreadable();
      validOffset(supplement.asNumber());
      const hybrid = streamTable();
      for (const [number, entry] of tableOf(hybrid.entries)) {
        const primary = table.get(number);
        // A hybrid table can reserve a free slot for a compressed object.
        if (primary && !agrees(primary,entry) && !(primary.deleted && entry.inObjectStream && !entry.deleted)) unreadable();
        table.set(number,entry);
      }
    }
    for (const [number, entry] of table) if (!current.has(number)) current.set(number,entry);
    if (current.size>100_000) unreadable();
    const previous = dict.get(name('Prev'));
    if (previous === undefined) break;
    if (!(previous instanceof PDFNumber)) unreadable();
    offset = previous.asNumber();
  }
  // Do not accept a catalog found by searching unrelated objects after the
  // trailer root was lost or changed. Readers differ in this recovery.
  if (!(root instanceof PDFRef) || pdf.context.lookup(root)!==pdf.catalog || pdf.catalog.lookup(name('Type'))!==name('Catalog') || !current.has(root.objectNumber) || current.get(root.objectNumber).deleted) unreadable();
  // Every live cross-reference must agree with the actual parsed definition.
  // A damaged header with a missing object is ambiguous even when no object
  // number occurs twice. Linearised files may link forward within the chain.
  for (const [number,entry] of current) {
    if (entry.deleted) continue;
    const latest=definitions.get(number)?.at(-1);
    if (!latest) unreadable();
    if (latest.stream === undefined) {
      // A live object header cannot be joined to another regular token.
      // Junk after EOF that is not referenced need not be interpreted.
      if (latest.offset>0 && ![0,9,10,12,13,32].includes(bytes[latest.offset-1])) unreadable();
      if (entry.inObjectStream || entry.offset !== latest.offset || entry.ref.generationNumber !== latest.ref.generationNumber) unreadable();
    } else if (!entry.inObjectStream || entry.offset !== latest.stream || entry.ref.generationNumber !== latest.index) unreadable();
  }
  for (const list of duplicates) {
    const entry=current.get(list[0].ref.objectNumber);
    if (!entry || entry.deleted) unreadable();
  }
}

// A usage-rights signature is recognised only at the catalog's Perms/UR
// or Perms/UR3 entry, and only with its matching usage-rights transform.
function usageRights(pdf) {
  const permsRef = pdf.catalog.get(name('Perms'));
  const perms = pdf.context.lookup(permsRef);
  if (!(perms instanceof PDFDict)) return;
  const keys = ['UR', 'UR3'].filter(key => perms.has(name(key)));
  if (!keys.length) return;
  if (keys.length !== 1 || perms.keys().length !== 1) refuse('document_already_signed');
  const key = name(keys[0]);
  const signatureRef = perms.get(key), signature = pdf.context.lookup(signatureRef);
  if (!(signature instanceof PDFDict) || signature.lookup(name('Type')) !== name('Sig')) refuse('document_already_signed');
  const range = signature.lookup(name('ByteRange'));
  const contents = signature.lookup(name('Contents'));
  if (!(range instanceof PDFArray) || range.size() !== 4 ||
      !(contents instanceof PDFHexString || contents instanceof PDFString) || !contents.asBytes().length) refuse('document_already_signed');
  const values = range.asArray().map(value => value instanceof PDFNumber ? value.asNumber() : NaN);
  if (!values.every(value => Number.isSafeInteger(value) && value >= 0) ||
      values[0] !== 0 || values[1] === 0 || values[2] <= values[1] || values[2] + values[3] > bytes.length) refuse('document_already_signed');
  const references = signature.lookup(name('Reference'));
  if (!(references instanceof PDFArray) || references.size() !== 1) refuse('document_already_signed');
  const reference = references.lookup(0);
  if (!(reference instanceof PDFDict) || reference.lookup(name('Type')) !== name('SigRef') ||
      reference.lookup(name('TransformMethod')) !== key || reference.lookup(name('Data')) !== pdf.catalog) refuse('document_already_signed');
  const params = reference.lookup(name('TransformParams'));
  if (!(params instanceof PDFDict) || params.lookup(name('Type')) !== name('TransformParams')) refuse('document_already_signed');
  return { permsRef, perms, key, signatureRef, signature };
}

// The permissive inflater can return partial drawing bytes after a damaged
// checksum or invalid compressed block. Verify the compressed bytes before
// handing them to that decoder. Images have a separate bounded size limit.
function checkStream(stream, allowUnresolvedLength = false) {
  if (stream.dict.lookup(name('Type'))===name('EmbeddedFile')) return;
  const length=stream.dict.lookup(name('Length'));
  if (length instanceof PDFNumber) {
    if (length.asNumber()!==stream.getContents().length) unreadable();
  } else if (!(allowUnresolvedLength && length===undefined && stream.dict.get(name('Length')) instanceof PDFRef)) unreadable();
  let filter=stream.dict.lookup(name('Filter'));
  if (filter instanceof PDFArray) filter=filter.lookup(0);
  if (filter!==name('FlateDecode') && filter!==name('Fl')) return;
  const image=stream.dict.lookup(name('Subtype'))===name('Image');
  try { inflateSync(stream.getContents(),{maxOutputLength:(image?64:32)*1024*1024}); }
  catch(error) {
    if (error instanceof Error && /out of memory|allocation failed/i.test(error.message)) throw error;
    unreadable();
  }
}

// A stream declaring a compressed picture must at least have the matching
// file signature. Some readers silently omit an invalid image, while others
// report an error or display a placeholder.
function checkImageHeader(stream) {
  let filter=stream.dict.lookup(name('Filter'));
  if (filter instanceof PDFArray) filter=filter.lookup(0);
  if (![name('JPXDecode'),name('DCTDecode'),name('DCT')].includes(filter)) return;
  const data=stream.getContents();
  const starts=prefix=>prefix.every((byte,index)=>data[index]===byte);
  if (filter === name('JPXDecode')) {
    if (!starts([0xff,0x4f,0xff,0x51]) && !starts([0,0,0,12,0x6a,0x50,0x20,0x20,13,10,0x87,10])) unreadable();
  } else if (!starts([0xff,0xd8,0xff])) unreadable();
}

function checkSignaturesAndContent(pdf) {
  const rights = usageRights(pdf);
  let hasOptionalContent = pdf.catalog.has(name('OCProperties'));
  const layerActions = [];
  const pending = pdf.context.enumerateIndirectObjects().map(([, object]) => object);
  const visited = new Set();
  function visitChild(parent, key, child) {
    if (rights) {
      const target = child instanceof PDFRef ? pdf.context.lookup(child) : child;
      if (target === rights.signature && (parent !== rights.perms || key !== rights.key)) refuse('document_already_signed');
      if (target === rights.perms && (parent !== pdf.catalog || key !== name('Perms'))) refuse('document_already_signed');
    }
    pending.push(child);
  }
  while (pending.length) {
    const object = pending.pop();
    if (visited.has(object)) continue;
    visited.add(object);
    if (object instanceof PDFRawStream) {
      checkStream(object);
      if (object.dict.lookup(name('Subtype')) === name('Image')) checkImageHeader(object);
      if (['F','FFilter','FDecodeParms'].some(key => object.dict.has(name(key))) ||
          (([name('Form'), name('Image')].includes(object.dict.lookup(name('Subtype'))) || object.dict.lookup(name('Type')) === name('XObject')) && ['Ref','OPI'].some(key => object.dict.has(name(key))))) refuse('document_active_content');
      visitChild(object, undefined, object.dict);
    }
    if (object instanceof PDFArray) for (const child of object.asArray()) visitChild(object, undefined, child);
    if (!(object instanceof PDFDict)) continue;
    const get = key => object.lookup(name(key));
    if (object.has(name('OC')) || [name('OCG'), name('OCMD')].includes(get('Type'))) hasOptionalContent = true;
    if (get('S') === name('SetOCGState')) layerActions.push(object);
    if (object.has(name('DocMDP')) || object.has(name('FieldMDP')) ||
        [name('DocMDP'), name('FieldMDP')].includes(get('TransformMethod'))) refuse('document_already_signed');
    if (object !== rights?.signature && (object.has(name('ByteRange')) ||
        [name('Sig'), name('DocTimeStamp')].includes(get('Type')))) refuse('document_already_signed');
    if (object.has(name('V')) && get('V') !== PDFNull) {
      let field = object;
      const ancestors = new Set();
      while (field instanceof PDFDict && !ancestors.has(field)) {
        ancestors.add(field);
        if (field.lookup(name('FT')) === name('Sig')) {
          const value=get('V');
          if ((value instanceof PDFString || value instanceof PDFHexString) && !value.decodeText().trim()) break;
          refuse('document_already_signed');
        }
        field = field.lookup(name('Parent'));
      }
    }
    if (['JS', 'JavaScript', 'XFA'].some(key => object.has(name(key))) ||
      [name('JavaScript'), name('Launch')].includes(get('S'))) refuse('document_active_content');
    for (const [key, child] of object.entries()) visitChild(object, key, child);
  }
  // Canonicalisation invalidates usage rights. Remove the entry before saving
  // the presented file, after proving that the permission is not shared.
  if (rights) {
    rights.perms.delete(rights.key);
    pdf.catalog.delete(name('Perms'));
    if (rights.signatureRef instanceof PDFRef) pdf.context.delete(rights.signatureRef);
    if (rights.permsRef instanceof PDFRef) pdf.context.delete(rights.permsRef);
  }
  return { hasOptionalContent, layerActions };
}

async function open() {
  if (hasEncryptionTrailer()) refuse('document_encrypted');
  const pdf = await loadUnambiguous();
  if (pdf.isEncrypted) refuse('document_encrypted');
  const { hasOptionalContent, layerActions } = checkSignaturesAndContent(pdf);
  checkPageTree(pdf);
  const pages = pdf.getPages();
  if (pages.length > limits.documentPages) refuse('document_too_many_pages');
  if (!pages.length) unreadable();
  const geometries = pages.map(geometry);
  if (operation === 'inspect') {
    checkFormBudget(pdf,pages);
    normaliseAnnotations(pdf, pages);
    const layerCheck = createLayerCheck(pdf, hasOptionalContent, layerActions);
    let remainingContentBytes = 64 * 1024 * 1024;
    // Validate and isolate all original drawing operations before presenting them.
    // Sealing receives this exact, hash-checked copy, so it adds marks without
    // decoding and rechecking the already-validated drawing streams.
    for (const page of pages) {
      remainingContentBytes -= isolateContents(pdf, page, true, remainingContentBytes, layerCheck);
      page.node.normalizedEntries();
    }
    const discarded = await flattenAnnotations(pdf, pages);
    stripUnpresented(pdf, discarded);
  }
  return { pdf, geometry: geometries };
}

// Count both page annotations and widgets reached through the form tree before
// normalisation can copy or attach them. Bound nonterminal field nodes too.
function checkFormBudget(pdf,pages) {
  const widgets=new Set(),fields=new Set(),arrays=new Set(),pending=[];
  let annotations=0;
  for (const page of pages) {
    const array=page.node.Annots();
    if (!(array instanceof PDFArray)) continue;
    annotations+=array.size();
    if (annotations>2000) complexForm();
    for (let i=0;i<array.size();i++) {
      const widget=array.lookup(i);
      if (widget instanceof PDFDict && widget.lookup(name('Subtype'))===name('Widget')) widgets.add(widget);
    }
  }
  const form=pdf.catalog.lookup(name('AcroForm'));
  if (form instanceof PDFDict) pending.push(form.lookup(name('Fields')));
  while (pending.length) {
    const array=pending.pop();
    if (!(array instanceof PDFArray) || arrays.has(array)) continue;
    arrays.add(array);
    if (array.size()>4000) complexForm();
    for (let i=0;i<array.size();i++) {
      const field=array.lookup(i);
      if (!(field instanceof PDFDict) || fields.has(field)) continue;
      fields.add(field);
      if (field.lookup(name('Subtype'))===name('Widget')) widgets.add(field);
      if (fields.size>4000||widgets.size>2000) complexForm();
      pending.push(field.lookup(name('Kids')));
    }
  }
}

// Validate the tree before pdf-lib's recursive traversal or inheritance lookup.
function checkPageTree(pdf) {
  const root = pdf.catalog.lookup(name('Pages'));
  const pending = [{ node: root, parent: undefined, depth: 0 }], visited = new Set();
  let count = 0;
  while (pending.length) {
    const { node, parent, depth } = pending.pop();
    if (!(node instanceof PDFDict) || visited.has(node) || depth > 100 || node.lookup(name('Parent')) !== parent) unreadable();
    visited.add(node);
    const type = node.lookup(name('Type'));
    if (type === name('Page')) {
      if (++count > limits.documentPages) refuse('document_too_many_pages');
    } else if (type === name('Pages')) {
      const kids = node.lookup(name('Kids')), declared=node.lookup(name('Count'));
      if (!(kids instanceof PDFArray) || !(declared instanceof PDFNumber) || !Number.isSafeInteger(declared.asNumber()) || declared.asNumber()<0) unreadable();
      for (let i = 0; i < kids.size(); i++) pending.push({ node: kids.lookup(i), parent: node, depth: depth + 1 });
    } else unreadable();
  }
}

// A form invocation has its own graphics state even if the original forgot to close q.
function isolateContents(pdf, page, mark, remaining, layerCheck) {
  const contents = page.node.Contents();
  if (!contents) { layerCheck.checkPage(page, Buffer.alloc(0)); return 0; }
  const streams = contents instanceof PDFArray ? contents.asArray().map(ref => pdf.context.lookup(ref)) : [contents];
  const parts = [];
  let length = 0;
  for (const stream of streams) {
    if (!(stream instanceof PDFRawStream)) unreadable();
    const data = decodeDrawing(stream);
    length += data.length + 1;
    if (length > remaining) unreadable();
    parts.push(data, Buffer.from('\n'));
  }
  const combined = Buffer.concat(parts);
  const balanced=layerCheck.checkPage(page, combined);
  if (!mark || !parts.length) return length;
  const context = pdf.context;
  // Keep well-formed drawing at page level. Moving it into a form can change
  // rasterisation inside a page transparency group, even without annotations.
  // The enclosing graphics state and final path reset isolate later marks.
  if (balanced) {
    const entries=contents instanceof PDFArray?contents.asArray():[page.node.get(name('Contents'))];
    if (entries.every(entry=>entry instanceof PDFRef)) {
      const reset=context.register(context.flateStream('\nn\n'));
      page.node.set(name('Contents'),context.obj([context.getPushGraphicsStateContentStream(),...entries,reset,context.getPopGraphicsStateContentStream()]));
    } else {
      const wrapped=Buffer.concat([Buffer.from('q\n'),combined,Buffer.from('\nn\nQ')]);
      page.node.set(name('Contents'),context.register(context.stream(deflateSync(wrapped),{Filter:'FlateDecode'})));
    }
    return length;
  }
  const box = page.getMediaBox();
  const resources = page.node.Resources() ?? context.obj({});
  const form = context.stream(deflateSync(combined), {
    Filter: 'FlateDecode', Type: 'XObject', Subtype: 'Form', BBox: [box.x, box.y, box.x + box.width, box.y + box.height], Resources: resources,
  });
  const ref = context.register(form);
  const pageResources = resources.clone();
  const xObjects = resources.lookupMaybe(name('XObject'), PDFDict)?.clone() ?? context.obj({});
  const key = xObjects.uniqueKey('OriginalContent');
  xObjects.set(key, ref);
  pageResources.set(name('XObject'), xObjects);
  page.node.set(name('Resources'), pageResources);
  page.node.set(name('Contents'), context.register(context.flateStream(`q ${key} Do Q`)));
  return length;
}

function geometry(page) {
  const crop = page.getCropBox(), media = page.getMediaBox();
  const x = Math.max(crop.x, media.x), y = Math.max(crop.y, media.y);
  const width = Math.min(crop.x + crop.width, media.x + media.width) - x;
  const height = Math.min(crop.y + crop.height, media.y + media.height) - y;
  const unit = page.node.lookupMaybe(name('UserUnit'), PDFNumber)?.asNumber() ?? 1;
  const rotation = ((page.getRotation().angle % 360) + 360) % 360;
  if (![x, y, width, height, unit].every(Number.isFinite) || width <= 0 || height <= 0 || unit <= 0 || ![0,90,180,270].includes(rotation)) unreadable();
  const swapped = rotation % 180 !== 0;
  const widthPt = (swapped ? height : width) * unit, heightPt = (swapped ? width : height) * unit;
  if (!Number.isFinite(widthPt) || !Number.isFinite(heightPt) || widthPt <= 0 || heightPt <= 0) unreadable();
  if (widthPt > limits.pageSidePt || heightPt > limits.pageSidePt) refuse('document_page_too_large');
  return { x, y, width, height, unit, rotation, widthPt, heightPt };
}

function point(g, x, y) {
  x /= g.unit; y /= g.unit;
  switch (g.rotation) {
    case 0: return { x: g.x + x, y: g.y + g.height - y };
    case 90: return { x: g.x + y, y: g.y + x };
    case 180: return { x: g.x + g.width - x, y: g.y + y };
    case 270: return { x: g.x + g.width - y, y: g.y + g.height - x };
  }
}

async function fontFor(pdf, customName) {
  const { default: fontkit } = await import('@pdf-lib/fontkit');
  pdf.registerFontkit(fontkit);
  return pdf.embedFont(await readFile(new URL('./DejaVuSans.ttf', import.meta.url)), { subset: true, customName });
}

const printable = (_font, text) => formatText(text, supported);
const printedName = text => formatText(text, supported, true);

function assertTyped(_font, name) {
  if (!typedSignatureSupported(name, supported)) refuse('invalid_request',[{path:'signature.typedName',message:'Type a name using supported letters without symbols, or draw your signature.'}]);
}

function textMark(page, g, box, font, value) {
  const text = printable(font, value);
  const layout = layoutText(text,box,(line,size)=>font.widthOfTextAtSize(line,size));
  if (!layout) refuse('invalid_request',[{path:'signature.typedName',message:'The text does not fit at a readable size. Use a shorter name or a larger box.'}]);
  const {size,lines} = layout;
  const first = lines.length===1 ? box.height*0.75 : (box.height-size*2.5)/2+size;
  for(const [index,line] of lines.entries()) page.drawText(line,{...point(g,box.x,box.y+first+index*size*1.2),font,size:size/g.unit,rotate:degrees(g.rotation)});
}

/** A cross in a box that was ticked, at the same place as on the signer's page. */
function cross(pdf, geometries, box) {
  const g = geometries[box.page - 1];
  if (!boxFits(g, box)) refuse('internal_error');
  const at = (x, y) => point(g, box.x + box.width * x, box.y + box.height * y);
  for (const [start, end] of [[at(0.2, 0.2), at(0.8, 0.8)], [at(0.8, 0.2), at(0.2, 0.8)]]) pdf.getPage(box.page - 1).drawLine({ start, end, thickness: 1.2 / g.unit });
}

/** Prints the lines that the service laid out for the blanks of a template. Nothing else on the pages changes. */
async function fill(pdf, geometries) {
  // Sealing adds the same font with other letters to this file, so the two need different names.
  printLines(pdf, geometries, await fontFor(pdf, 'BLANKS+DejaVuSans'), input.lines);
}
function printLines(pdf, geometries, font, lines) {
  for (const { page, x, y, size, text } of lines) {
    const g = geometries[page - 1];
    pdf.getPage(page - 1).drawText(text, { ...point(g, x, y), font, size: size / g.unit, rotate: degrees(g.rotation) });
  }
}

/** Saves the PDF that people will read and sign, and reads it again before anybody relies on it. */
async function present(pdf, geometries) {
  const pages = geometries.map(({ widthPt, heightPt }) => ({ widthPt, heightPt }));
  const presented = await pdf.save({ updateFieldAppearances: false, useObjectStreams: true });
  if (presented.length > limits.presentedBytes) refuse('document_too_large');
  const clean = await PDFDocument.load(presented, { updateMetadata: false, throwOnInvalidObject: true });
  checkPageTree(clean);
  const checked = clean.getPages().map(page => {
    const { widthPt, heightPt } = geometry(page);
    return { widthPt, heightPt };
  });
  if (JSON.stringify(checked) !== JSON.stringify(pages)) unreadable();
  return { pages, presented, presentedSha256: hash(presented) };
}

const invalidImage = () => refuse(operation === 'signature_image' ? 'invalid_request' : 'document_unreadable');
const adam7 = [[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]];

function pngHeader(png) {
  if (!(png instanceof Uint8Array) || png.length < 45 || png.length > limits.signatureImageChars ||
      !png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ||
      png.readUInt32BE(8) !== 13 || png.toString('ascii',12,16) !== 'IHDR') invalidImage();
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  if (!width || !height || width > 4096 || height > 4096 || width * height > 4_000_000) invalidImage();
  const depth = png[24], colour = png[25], interlace = png[28];
  const channels = {0:1, 2:3, 3:1, 4:2, 6:4}[colour];
  const depths = {0:[1,2,4,8,16], 2:[8,16], 3:[1,2,4,8], 4:[8,16], 6:[8,16]}[colour];
  if (!depths?.includes(depth) || png[26] !== 0 || png[27] !== 0 || ![0,1].includes(interlace)) invalidImage();
  const passes = (interlace ? adam7 : [[0,0,1,1]]).map(([x,y,dx,dy]) => ({
    x,y,dx,dy, width: Math.max(0, Math.ceil((width-x)/dx)), height: Math.max(0, Math.ceil((height-y)/dy)),
  })).filter(pass => pass.width && pass.height);
  const expected = passes.reduce((sum, pass) => sum + pass.height * (1 + Math.ceil(pass.width * channels * depth / 8)), 0);
  return { width, height, depth, colour, channels, passes, expected };
}

function pngChunks(png, header) {
  const data = [];
  let palette, transparency, offset = 8, ended = false, afterData = false;
  const maxSample = 2 ** header.depth - 1;
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset), end = offset + 12 + length;
    if (end > png.length) invalidImage();
    const type = png.toString('latin1', offset + 4, offset + 8);
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type) || crc32(png.subarray(offset + 4, end - 4)) !== png.readUInt32BE(end - 4)) invalidImage();
    const chunk = png.subarray(offset + 8, end - 4);
    if (data.length && type !== 'IDAT') afterData = true;
    switch (type) {
      case 'IHDR':
        if (offset !== 8 || length !== 13) invalidImage();
        break;
      case 'PLTE':
        if (palette || transparency || data.length || [0,4].includes(header.colour) || !length || length % 3 || length > 768 ||
            (header.colour === 3 && length / 3 > maxSample + 1)) invalidImage();
        palette = chunk;
        break;
      case 'tRNS':
        if (transparency || data.length || [4,6].includes(header.colour)) invalidImage();
        if (header.colour === 3) {
          if (!palette || !length || length > palette.length / 3) invalidImage();
        } else {
          if (length !== header.channels * 2) invalidImage();
          for (let i = 0; i < length; i += 2) if (chunk.readUInt16BE(i) > maxSample) invalidImage();
        }
        transparency = chunk;
        break;
      case 'IDAT':
        if (afterData || (header.colour === 3 && !palette)) invalidImage();
        data.push(chunk);
        break;
      case 'IEND':
        if (length || !data.length || end !== png.length) invalidImage();
        ended = true;
        break;
      case 'acTL': case 'fdAT': case 'fcTL':
        invalidImage(); break;
      default:
        if (type[0] === type[0].toUpperCase()) invalidImage();
    }
    offset = end;
    if (ended) break;
  }
  if (!ended) invalidImage();
  const compressed = Buffer.concat(data);
  const { buffer: raw, engine } = inflateSync(compressed, { maxOutputLength: header.expected, info: true });
  if (raw.length !== header.expected || engine.bytesWritten !== compressed.length) invalidImage();
  return { raw, palette, transparency };
}

function paeth(left, above, diagonal) {
  const predicted = left + above - diagonal;
  const a = Math.abs(predicted - left), b = Math.abs(predicted - above), c = Math.abs(predicted - diagonal);
  return a <= b && a <= c ? left : b <= c ? above : diagonal;
}

function unfilter(row, previous, filter, distance) {
  if (filter > 4) invalidImage();
  if (filter === 0) return;
  for (let i = 0; i < row.length; i++) {
    const left = i >= distance ? row[i-distance] : 0, above = previous?.[i] ?? 0;
    const diagonal = i >= distance ? previous?.[i-distance] ?? 0 : 0;
    switch (filter) {
      case 1: row[i] += left; break;
      case 2: row[i] += above; break;
      case 3: row[i] += (left + above) >>> 1; break;
      case 4: row[i] += paeth(left, above, diagonal); break;
    }
  }
}

function sample(row, index, depth) {
  if (depth === 8) return row[index];
  if (depth === 16) return row.readUInt16BE(index * 2);
  const bit = index * depth;
  return (row[bit >>> 3] >>> (8 - depth - (bit & 7))) & (2 ** depth - 1);
}

// Decode bounded scanlines once. In particular, transparency comparisons for 16-bit
// samples must happen before downsampling to the 8-bit channels used by the PDF.
function decodeSignature(value) {
  if (!(value instanceof Uint8Array) || value.length > limits.signatureImageChars) invalidImage();
  const png = Buffer.from(value);
  const header = pngHeader(png);
  const { width, height, depth, colour, channels, passes } = header;
  const { raw, palette, transparency } = pngChunks(png, header);
  const rgbChannel = new Uint8Array(width * height * 3), alphaChannel = new Uint8Array(width * height);
  let offset = 0, totalStrength = 0, darkPixels = 0, minX = width, minY = height, maxX = -1, maxY = -1;
  const penLuminance = 0.2126 * 70 + 0.7152 * 110 + 0.0722 * 220;
  const max = 2 ** depth - 1, distance = Math.ceil(channels * depth / 8);
  const toByte = depth === 8 ? n => n : n => Math.round(n * 255 / max);
  const transparentSamples = transparency && colour !== 3 ? Array.from({length:channels}, (_, i) => transparency.readUInt16BE(i*2)) : [];
  for (const pass of passes) {
    const rowBytes = Math.ceil(pass.width * channels * depth / 8);
    let previous;
    for (let y = 0; y < pass.height; y++) {
      const filter = raw[offset++], row = raw.subarray(offset, offset + rowBytes);
      offset += rowBytes;
      unfilter(row, previous, filter, distance);
      previous = row;
      for (let x = 0; x < pass.width; x++) {
        const i = x * channels, first = sample(row, i, depth);
        let r, g, b, a = 255;
        if (colour === 3) {
          const p = first * 3;
          if (p + 2 >= palette.length) invalidImage();
          r = palette[p]; g = palette[p+1]; b = palette[p+2]; a = transparency?.[first] ?? 255;
        } else if (colour === 0 || colour === 4) {
          r = g = b = toByte(first);
          if (colour === 4) a = toByte(sample(row, i+1, depth));
          else if (first === transparentSamples[0]) a = 0;
        } else {
          const green = sample(row, i+1, depth), blue = sample(row, i+2, depth);
          r = toByte(first); g = toByte(green); b = toByte(blue);
          if (colour === 6) a = toByte(sample(row, i+3, depth));
          else if (first === transparentSamples[0] && green === transparentSamples[1] && blue === transparentSamples[2]) a = 0;
        }
        const pixel = (pass.y + y * pass.dy) * width + pass.x + x * pass.dx;
        // The pen colour is full strength, as is anything darker. White
        // is transparent; lighter source pixels retain proportional strength.
        const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const strength = Math.round(a * Math.min(1, (255 - luminance) / (255 - penLuminance)));
        rgbChannel[pixel*3] = 70; rgbChannel[pixel*3+1] = 110; rgbChannel[pixel*3+2] = 220;
        alphaChannel[pixel] = strength; totalStrength += strength;
        if (strength >= drawnSignatureLimits.minStrength) {
          const px = pixel % width, py = Math.floor(pixel / width);
          darkPixels++; minX = Math.min(minX, px); maxX = Math.max(maxX, px); minY = Math.min(minY, py); maxY = Math.max(maxY, py);
        }
      }
    }
  }
  // Measure at the smallest legal signature box, preserving aspect ratio.
  const minimum = limits.signatureBoxMinPt;
  const scale = Math.min(minimum.width/width,minimum.height/height);
  if (darkPixels < drawnSignatureLimits.minDarkPixels || darkPixels * scale * scale < drawnSignatureLimits.minAreaPt2 || Math.max(maxX - minX + 1, maxY - minY + 1) * scale < drawnSignatureLimits.minSpanPt) refuse('invalid_request',[{path:'signature.imagePng',message:'Draw your signature larger with a clear, dark stroke.'}]);
  // A broad wash must not obscure text. Sparse strokes retain stronger contrast.
  const coverage = totalStrength / (255 * width * height);
  const maximumOpacity = 0.85 - 0.79 * Math.max(0, Math.min(1, (coverage - 0.15) / 0.35));
  for (let i = 0; i < alphaChannel.length; i++) alphaChannel[i] = Math.round(alphaChannel[i] * maximumOpacity);
  return { width, height, bitsPerComponent: 8, rgbChannel, alphaChannel };
}

async function embedSignatureImage(pdf, png) {
  const decoded = decodeSignature(png);
  // Use the PDF library's image embedding path with the already decoded channels.
  const image = PDFImage.of(pdf.context.nextRef(), pdf, new PngEmbedder(decoded));
  await image.embed();
  return image;
}

async function signatureMark(pdf, page, g, box, font, signer, images) {
  if (signer.signature.method === 'typed') {
    assertTyped(font, signer.signature.typedName);
    return textMark(page, g, box, font, signer.signature.typedName);
  }
  let image = images.get(signer.signerId);
  if (!image) {
    image = await embedSignatureImage(pdf, signer.signature.imagePng);
    images.set(signer.signerId, image);
  }
  const scale = Math.min(box.width / image.width, box.height / image.height);
  const width = image.width * scale, height = image.height * scale;
  page.drawImage(image, { ...point(g, box.x + (box.width - width) / 2, box.y + (box.height + height) / 2), width: width / g.unit, height: height / g.unit, rotate: degrees(g.rotation), blendMode: BlendMode.Multiply });
}

function writer(pdf, font) {
  let page, y = 0;
  const size = 11, widths = new Map();
  function width(char) {
    if (!widths.has(char)) widths.set(char, font.widthOfTextAtSize(char, size));
    return widths.get(char);
  }
  return (value, exact = false) => {
    const text = printable(font, exact ? String(value) : String(value).replace(/[\s\p{White_Space}]+/gu, ' ').trim());
    let line = '', lineWidth = 0, x = 42;
    const available = () => 542 - x;
    const emit = () => {
      if (!page || y < 48) { page = pdf.addPage([595,842]); y = 794; }
      page.drawText(line, { x, y, font, size });
      y -= 16; line = ''; lineWidth = 0; x = 58;
    };
    if (exact) {
      for (const char of text) {
        const charWidth = width(char);
        if (lineWidth + charWidth > available()) emit();
        line += char; lineWidth += charWidth;
      }
      emit(); return;
    }
    for (const word of text.split(' ')) {
      const wordWidth = [...word].reduce((sum, char) => sum + width(char), 0);
      if (line && lineWidth + width(' ') + wordWidth > available()) emit();
      if (line) { line += ' '; lineWidth += width(' '); }
      for (const char of word) {
        const charWidth = width(char);
        if (lineWidth + charWidth > available()) emit();
        line += char; lineWidth += charWidth;
      }
    }
    emit();
  };
}

/** Remembers where it was written. Looking for it afterwards could find the same bytes in the uploaded document. */
class SignatureDictionary extends PDFInvalidObject {
  copyBytesInto(buffer, offset) {
    this.writtenAt = offset;
    return super.copyBytesInto(buffer, offset);
  }
}

/** Saves the PDF with an invisible signature field and an empty place for the signature, which is made outside this worker. */
async function saveWithPlace(pdf, options) {
  const { reservedBytes, signedAt } = input.signing, { context, catalog } = pdf, width = 10;
  const time = `D:${signedAt.replace(/\D/g, '').slice(0, 14)}Z`;
  const before = `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /ETSI.CAdES.detached /M (${time}) /ByteRange [0${' '.repeat(3 * (width + 1))}] /Contents `;
  const place = `<${'0'.repeat(reservedBytes * 2)}>`;
  // This kind of object never goes into a compressed stream, where its bytes could not be found.
  const dictionary = new SignatureDictionary(Buffer.from(`${before}${place} >>`, 'latin1'));
  const page = pdf.getPage(0);
  const field = context.register(context.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFString.of('Signature'), V: context.register(dictionary), P: page.ref, Rect: [0, 0, 0, 0], F: 132 }));
  page.node.addAnnot(field);
  catalog.set(name('AcroForm'), context.obj({ Fields: [field], SigFlags: 3 }));
  catalog.set(name('Extensions'), context.obj({ ESIC: { BaseVersion: '1.7', ExtensionLevel: 5 } }));
  const saved = await pdf.save(options);
  const start = dictionary.writtenAt + before.length, end = start + place.length;
  const range = [start, end, saved.length - end].map(value => ` ${String(value).padEnd(width)}`).join('');
  saved.set(Buffer.from(range, 'latin1'), dictionary.writtenAt + before.indexOf('[0') + 2);
  return { bytes: saved, start, end };
}

function confirmedStatement() {
  // An office draft is confirmed when it is sent, after it was created.
  const statement = input.evidence.find(event => event.type === 'sent' && event.statement)?.statement
    ?? input.evidence.find(event => event.type === 'created')?.statement;
  if (!statement || statement.agreedBy !== input.confirmedBy) refuse('internal_error');
  return statement;
}

async function seal(pdf, geometries) {
  confirmedStatement();
  const font = await fontFor(pdf), images = new Map();
  const signers = new Map(input.signers.map(signer => [signer.signerId, signer]));
  if (input.placement.mode === 'fields') {
    for (const [index, box] of input.placement.fields.entries()) {
      const g = geometries[box.page - 1], signer = signers.get(box.signerId);
      if (!boxFits(g,box)) refuse('field_out_of_bounds',[boxIssue(box,index,signer?.name ?? box.signerId)]);
      const minimum = box.type === 'signature' ? limits.signatureBoxMinPt : box.type === 'initials' ? limits.initialsBoxMinPt : limits.textBoxMinPt;
      if (box.width<minimum.width || box.height<minimum.height) refuse('invalid_request',[{path:`fields.${index}`,message:`Box ${index+1} must be at least ${minimum.width} by ${minimum.height} points. Enlarge the box.`}]);
      if (!signer) unreadable();
      const page = pdf.getPage(box.page - 1);
      if (box.type === 'signature') await signatureMark(pdf, page, g, box, font, signer, images);
      else if (box.type === 'name') textMark(page, g, box, font, printedName(signer.name));
      else if (box.type === 'date') textMark(page, g, box, font, formatDate(signer.signedAt));
      // Printed below, with everything else that signers filled in.
      else if (box.type === 'initials') { if (!input.filledIn) refuse('internal_error'); }
      // A finished document must never say something that nobody meant.
      else refuse('internal_error');
    }
    if (input.placement.inputs?.length && !input.filledIn) refuse('internal_error');
    if (input.filledIn) {
      printLines(pdf, geometries, font, input.filledIn.lines);
      for (const box of input.filledIn.crosses) cross(pdf, geometries, box);
    }
  } else {
    for (let i = 0; i < input.signers.length; i += 4) {
      const page = pdf.addPage([595,842]), g = geometry(page);
      textMark(page, g, { x: 42, y: 24, width: 511, height: 30 }, font, 'Signatures');
      for (const [index, signer] of input.signers.slice(i,i+4).entries()) {
        const y = 65 + index * 185;
        textMark(page, g, { x: 42, y, width: 511, height: 24 }, font, printedName(signer.name));
        textMark(page, g, { x: 42, y: y+26, width: 511, height: 20 }, font, `${signer.signedAt} UTC`);
        await signatureMark(pdf, page, g, { x: 42, y: y+52, width: 511, height: 110 }, font, signer, images);
      }
    }
  }
  if (input.signing) return saveWithPlace(pdf, { updateFieldAppearances: false });
  const sealed = await pdf.save({ updateFieldAppearances: false }), sealedSha256 = hash(sealed);
  const certificate = await certify(sealedSha256);
  return { sealed, sealedSha256, certificate, certificateSha256: hash(certificate) };
}

/** Writes the certificate PDF. It names the hash of the finished PDF, so that one has to be ready, with its signature. */
async function certify(sealedSha256) {
  const statement = confirmedStatement(), signers = new Map(input.signers.map(signer => [signer.signerId, signer]));
  const certificateDoc = await PDFDocument.create({ updateMetadata: false });
  const certificateFont = await fontFor(certificateDoc), write = writer(certificateDoc, certificateFont);
  const certificateName = value => printedName(String(value).replace(/[\s\p{White_Space}]+/gu, ' ').trim());
  write('Certificate of recorded electronic signatures');
  write('The service records signing-link use, submitted signatures and statements. The service has not verified the identities of the people using the links.');
  write(`Title: “${input.title}”`); write(`Request: ${input.requestId}`); write(`Last signature recorded by the service: ${input.allSignedAt} UTC`);
  write(`Account recorded by the service: ${certificateName(input.account.name)} (${input.account.id})`);
  // A filled-in PDF was never uploaded. The service made it from a template, and that is what people signed.
  const made = input.evidence.find(event => event.type === 'created')?.template, filled = made?.values && made;
  write(filled ? `SHA-256 of the document that the service made from template ${filled.id}, version ${filled.version}, and the texts filled in` : 'Uploaded original SHA-256'); write(input.originalSha256);
  write('Presented document SHA-256'); write(input.presentedSha256);
  write('Sealed SHA-256'); write(sealedSha256);
  write('The detached Ed25519 proof shows that the holder of this service’s proof key signed the fingerprints of the exact ' + (filled ? 'filled-in document' : 'original document') + ', presented PDF, sealed PDF and certificate together with the completion time recorded by the service. It does not show when or whether the files were sent to anyone.');
  if (input.signing) {
    const { subject, issuer, serialNumber, sha256 } = input.signing.certificate;
    write('The sealed PDF and this certificate each contain a digital signature of the organisation that runs this service. It is not the personal signature of anybody named here.');
    write(`Signing certificate of the service: “${subject}”`); write(`Issued by: “${issuer}”`);
    write(`Serial number: ${serialNumber}`); write('SHA-256 of the signing certificate'); write(sha256);
  }
  write(`Sender name supplied with the request: ${certificateName(input.senderName)}`); write(`Statement accepted with the supplied name ${certificateName(statement.agreedBy)}`);
  write(statement.version); write(statement.text);
  if (input.filledIn) write('Signers filled in some boxes themselves. What they filled in is listed with each signer, in quotation marks. Letters that cannot be printed stand there as codes. The service does not check whether it is true. Everybody was shown what people with an earlier place in the signing order had filled in. People with the same place in the order did not see what the others filled in.');
  for (const signer of input.signers) {
    write(`Signer name and email supplied with the request: ${certificateName(signer.name)} (${signer.email})`); write(`Signer ID: ${signer.signerId}`);
    const delivered = input.evidence.find(event => event.type === 'document_delivered' && event.signerId === signer.signerId && event.documentSha256 === input.presentedSha256 && Date.parse(event.occurredAt) <= Date.parse(signer.signedAt));
    if (delivered) write(`The service released the complete document with the presented SHA-256 for download by this signer: ${delivered.occurredAt} UTC. This does not show that the signer received or read it.`);
    else write('No release of the complete document recorded before this signature.');
    write(`Signature recorded: ${signer.signedAt} UTC; Method: ${signer.signature.method}; IP address recorded for the submission: ${signer.ip ?? 'Unavailable'}`);
    if (signer.signature.method === 'typed') writeTyped(signer.signature.typedName);
    else { write('Drawing SHA-256'); write(hash(signer.signature.imagePng)); }
    for (const sentence of input.filledIn?.sentences[signer.signerId] ?? []) write(sentence);
  }
  function writeTyped(text) {
    write(`Typed text: ${text}`, true);
    if (text !== text.normalize('NFC')) write(`Exact typed Unicode code points: ${[...text].map(c => 'U+' + c.codePointAt(0).toString(16).toUpperCase()).join(' ')}`);
  }
  write('Evidence trail');
  for (const event of input.evidence) {
    const description = ({ document_delivered: 'document released for download', link_opened: 'signing link used', signed: 'signature recorded', invited: 'invitation accepted by mail server', invite_failed: 'invitation send attempt failed', sent: 'request started', resent: 'replacement links issued', declined: 'decline recorded', completed: 'completion recorded' })[event.type] ?? event.type.replaceAll('_', ' ');
    write(`${description} — ${event.occurredAt} (UTC)`);
    write(`Event ID: ${event.id}`);
    if (event.signerId) write(`Signer named in request: ${certificateName(signers.get(event.signerId)?.name ?? event.signerId)} (${event.signerId})`);
    if (event.person) write(`Person named by the connected software: ${certificateName(event.person.name)} (${event.person.email ?? certificateName(event.person.id)})`);
    if (event.apiKeyId) write(`API key used: ${event.apiKeyId}`);
    if (!event.signerId && !event.apiKeyId && !event.statement) write('Actor identifier: Unavailable');
    write(`Presented document SHA-256: ${event.documentSha256}`);
    write(`IP address recorded: ${event.ip ?? 'Unavailable'}`);
    if (event.signature) {
      write(`Method: ${event.signature.method}`);
      if (event.signature.method === 'typed') writeTyped(event.signature.typedName);
      else { write('Drawing SHA-256'); write(event.signature.imageSha256); }
      if (event.signature.nameDifferenceStatement) write(event.signature.nameDifferenceStatement);
      if (event.signature.earlierAnswersSha256) { write('SHA-256 of what earlier signers had filled in, as it was shown to this signer'); write(event.signature.earlierAnswersSha256); }
    }
    if (event.files) { write('Sealed SHA-256'); write(event.files.sealedSha256); write('Certificate SHA-256'); write(event.files.certificateSha256); }
    if (event.template) write(`Made from template: ${event.template.id}, version ${event.template.version}`);
    for (const [blank, value] of Object.entries(event.template?.values ?? {})) {
      // In quotation marks and line by line, so that no text looks like one of the service's own sentences.
      const lines = value.split('\n');
      for (const [index, line] of lines.entries()) write(`Filled in for ${blank}${lines.length > 1 ? `, line ${index + 1}` : ''}: “${line}”`);
    }
    if (event.reason) write(`Reason: “${event.reason}”`);
    if (event.userAgent) write(`User-agent reported by the client: “${event.userAgent}”`);
    if (event.statement) {
      write(`Name recorded with acceptance: ${certificateName(event.statement.agreedBy)}; Version: ${event.statement.version}`);
      write(event.statement.text);
    }
  }
  return input.signing ? saveWithPlace(certificateDoc) : certificateDoc.save();
}

try {
  if (operation === 'signature_image') {
    await embedSignatureImage(await PDFDocument.create({ updateMetadata: false }), bytes);
    parentPort.postMessage({ value: undefined });
  } else if (operation === 'words') {
    if (hash(bytes) !== input.presentedSha256) unreadable();
    const { coveredWords } = await import('./page-words.mjs');
    parentPort.postMessage({ value: await coveredWords(bytes, input.pages, input.boxes) });
  } else if (operation === 'certificate') {
    parentPort.postMessage({ value: await certify(input.sealedSha256) });
  } else {
    const originalSha256 = hash(bytes);
    if (operation !== 'inspect' && originalSha256 !== input.presentedSha256) unreadable();
    const { pdf, geometry: geometries } = await open();
    let value;
    if (operation === 'inspect') {
      value = { sha256: originalSha256, ...await present(pdf, geometries) };
    } else if (operation === 'fill') {
      await fill(pdf, geometries);
      value = await present(pdf, geometries);
    } else value = await seal(pdf, geometries);
    parentPort.postMessage({ value });
  }
} catch (error) {
  const allowed = ['document_encrypted','document_already_signed','document_too_many_pages','document_page_too_large','field_out_of_bounds','document_active_content','document_hidden_content','document_incomplete_appearance','document_too_large','internal_error','invalid_request'];
  const message = error instanceof Error ? error.message : '';
  const memoryFailure = /out of memory|allocation failed|array buffer allocation/i.test(message);
  const fallback = operation === 'signature_image' ? 'invalid_request' : 'document_unreadable';
  parentPort.postMessage({ error: memoryFailure ? 'unavailable' : message === 'typed_signature_unrenderable' ? 'invalid_request' : allowed.includes(message) ? message : fallback, issues: error?.issues ?? (operation === 'signature_image' && !memoryFailure ? [{path:'signature.imagePng',message:'Draw your signature again or submit a valid, visible PNG image.'}] : undefined) });
}
