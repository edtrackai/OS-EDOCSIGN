import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { ANSWERS_CONSENT_VERSION, NAME_DIFFERENCE_VERSION, nameDifferenceStatement, SIGNER_CONSENT_VERSION, signerConsent, type AgreedWords, type Logger } from '../contract/index.js';
import { printsExactly } from '../pdf/certificate.mjs';
import { formatValue } from '../pdf/blanks.js';
import { english, ENGLISH, headerOf, nameOf, readTranslation, sayEnglish } from './index.js';
import { speaker, type Say, type Texts } from './say.mjs';

export type StatementKind = 'ordinary' | 'answers' | 'name';
const versions: Record<StatementKind, string> = { ordinary: SIGNER_CONSENT_VERSION, answers: ANSWERS_CONSENT_VERSION, name: NAME_DIFFERENCE_VERSION };
/** What a signer agrees to, and the two notes right above it. They are translated and confirmed together, and never shown in part. */
export const englishStatements: Texts = {
  'statement.ordinary': signerConsent('{name}', false).text,
  'statement.answers': signerConsent('{name}', true).text,
  'statement.name': nameDifferenceStatement('{name}'),
  'note.not_translated': 'The document itself is not translated. If you do not understand it, do not sign. Ask the sender or somebody you trust.',
  'note.records': english['signing.certificate_records']!,
};

/** Reads one edition of the statements in a language. It has the same form as the other translations, but here everything has to be there. */
export function readStatements(language: string, file: string) {
  const { texts, faults, missing, outdated, written } = readTranslation(language, file, englishStatements);
  for (const [name, words] of Object.entries(texts)) if (!printsExactly(String(words), formatValue)) faults.push(`${name}: the certificate cannot print this letter for letter`);
  // Only from the file itself, so that a confirmed edition stays as it is when the English words get a new version.
  return { texts, faults, missing, outdated, complete: !faults.length && !missing.length && !outdated.length, ...confirmationOf(file, written) };
}
/** Reads the texts of the page and the emails. What is missing or outdated is shown in English, and that does not touch the confirmation. */
export function readPage(language: string, file: string) {
  const { written, ...read } = readTranslation(language, file), name = nameOf(file);
  return { ...read, name, ...confirmationOf(file, [name, written]) };
}
/** People confirm exactly these words. After any change the fingerprint no longer fits, and the file is a draft again. */
function confirmationOf(file: string, words: unknown) {
  const fingerprint = createHash('sha256').update(JSON.stringify(words)).digest('hex'), { confirmed, fingerprint: kept } = stateOf(file);
  return { fingerprint, confirmed: confirmed && kept === fingerprint };
}

/** A line at the top says whether people have confirmed a file, and has the fingerprint of what they confirmed. */
export function stateOf(file: string): { confirmed: boolean; fingerprint?: string } {
  const state = headerOf(file).state ?? '', [found, , fingerprint] = /^confirmed on \d{4}-\d\d-\d\d by [^,]+(?:, [^,]+)*?(, fingerprint ([0-9a-f]{64}))?$/.exec(state) ?? [];
  if (!found && !/^draft\b/.test(state)) throw new Error('The state has to begin with "draft", or say "confirmed on <day> by <who>"');
  return { confirmed: Boolean(found), ...(fingerprint ? { fingerprint: fingerprint.slice(-64) } : {}) };
}

export interface Language {
  code: string;
  /** In its own words. */
  name: string;
  /** Nobody has confirmed the words yet. */
  draft: boolean;
  texts: Texts;
  say: Say;
  notes: { notTranslated: string; records: string };
  /** The words for this signer, and the English ones that they were translated from. */
  statement(kind: StatementKind, signerName: string): AgreedWords;
}
export type Languages = ReadonlyMap<string, Language>;
export const noLanguages: Languages = new Map();

const folder = new URL('./', import.meta.url);
/** The languages that there are files for. */
export const languageCodes = (at = folder) => readdirSync(at).filter(name => /^[a-z]{2,3}\.txt$/.test(name)).map(name => name.slice(0, -4));

/** Reads a language. It is a draft until the page and the newest statements are both confirmed, and undefined when the statements are not complete. */
export function readLanguage(code: string, at = folder, drafts = false): Language | undefined {
  const file = readFileSync(new URL(code + '.txt', at), 'utf8'), { texts, name, confirmed } = readPage(code, file), statements = new URL('statements/', at);
  const editions = readdirSync(statements).flatMap(name => { const [, edition] = new RegExp(`^${code}\\.(\\d+)\\.txt$`).exec(name) ?? []; return edition ? [Number(edition)] : []; }).sort((a, b) => b - a)
    .map(edition => ({ edition, ...readStatements(code, readFileSync(new URL(`${code}.${edition}.txt`, statements), 'utf8')) })).filter(({ complete }) => complete);
  // While somebody works on a new edition, the last confirmed one stays in use.
  const used = (drafts ? undefined : editions.find(({ confirmed }) => confirmed)) ?? editions[0];
  if (!used) return undefined;
  const words = speaker(used.texts, code);
  const draft = !confirmed || !used.confirmed;
  return {
    code, name, draft, texts, say: speaker(texts, code, sayEnglish),
    notes: { notTranslated: words('note.not_translated'), records: words('note.records') },
    statement: (kind, signerName) => ({ version: `${versions[kind]}/${code}.${used.edition}`, text: words('statement.' + kind, { name: signerName.trim() }), language: code, ...(draft ? { draft } : {}), english: { version: versions[kind], text: speaker(englishStatements, ENGLISH)('statement.' + kind, { name: signerName.trim() }) } }),
  };
}
/** The languages that the operator switched on. A draft is left out, and English used instead, except where drafts can be tried. */
export function createLanguages(codes: readonly string[], drafts: boolean, logger: Pick<Logger, 'warn'>, at = folder): Languages {
  return new Map(codes.flatMap(code => {
    const language = readLanguage(code, at, drafts);
    if (language && (drafts || !language.draft)) return [[code, language]];
    logger.warn('signing_language_not_confirmed', { kind: code });
    return [];
  }));
}
/** Stands first in every email of a trial with a draft, and always in English. */
export const DRAFT_EMAIL = 'This is a trial: nobody has confirmed the translation below. Not for real signatures.';
/** What is said about a language that is off. Nobody gets English without a word instead. */
export const notSwitchedOn = (languages: Languages) => 'This language is not switched on. Available: ' + [ENGLISH, ...languages.keys()].join(', ');
/** The fingerprint of everything that a signer sees in another language beside the button. The same version can have other words after somebody changed a file. */
export const wordsSha256 = (language: Language | undefined, asks: boolean, signerName: string) => language && createHash('sha256').update(JSON.stringify(
  [language.statement(asks ? 'answers' : 'ordinary', signerName).text, language.statement('name', signerName).text, language.notes.notTranslated, language.notes.records])).digest('hex');
/** What a signer agrees to, in one of the languages that are switched on, and otherwise in English. */
export const statementIn = (language: Language | undefined, kind: StatementKind, signerName: string): AgreedWords => language?.statement(kind, signerName)
  ?? (kind === 'name' ? { version: NAME_DIFFERENCE_VERSION, text: nameDifferenceStatement(signerName) } : signerConsent(signerName, kind === 'answers'));
