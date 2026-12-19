// SPDX-License-Identifier: MIT
import { isCalendarDate, readRecords } from '../models/collection.ts';
import type { Collection, LocatedRecord } from '../models/collection.ts';
import { attachmentPath, decodeLinkValue as decodeFileLink, fileLinkForPath } from '../models/attachments.ts';
import { collectionFiles, listNames } from '../models/document.ts';
import type { CollectionFile, GtdRecord, Metadata } from '../models/document.ts';
import { parseDocument, parseRecord } from '../parser/parseDocument.ts';
import {
  displayMetadataValue, encodeMetadataValue, isContextToken, isDescriptionToken, isProjectToken, metadataToken,
} from '../parser/tokens.ts';
import { recordBody, rewriteTokens } from '../serializer/recordText.ts';
import { serializeDocument } from '../serializer/serializeDocument.ts';
import { isEnergyContext } from '../rules/energy.ts';
import type { EnergyContext } from '../rules/energy.ts';
import { analyzeRelationships, horizonLevel, indexIdentities, locateSelection, newRecordId, recordKey, validNewRecordId, validRecordId } from '../rules/relationships.ts';
import { parseRecurrence } from '../rules/recurrence.ts';
import { appendLine } from './collectionEdits.ts';

export type EditableFile = Exclude<CollectionFile, 'done.txt'>;
export const editableFiles = collectionFiles.filter((file) => file !== 'done.txt');

export function canMoveRecordTo(source: CollectionFile, destination: EditableFile): boolean {
  if (source === 'projects.txt') return destination === 'somedaymaybe.txt';
  return source !== destination &&
    (destination !== 'projects.txt' || (source !== 'todo.txt' && source !== 'waitingfor.txt'));
}

export { listNames };

type Field = 'projects' | 'contexts' | 'priority' | 't' | 'due' | 'est' | 'rec' | 'who' | 'h' | 'url' | 'file';
export type Fields = Partial<Record<Field, string>>;
type Source = Pick<LocatedRecord, 'file' | 'line' | 'raw'>;
type RelationshipTarget = Source | { id: string };
export interface RelationshipDraft {
  parent?: RelationshipTarget | null;
  after?: readonly RelationshipTarget[];
  area?: RelationshipTarget | null;
}

const links = ['url', 'file'] as const;
export const editableFields: Record<EditableFile, readonly Field[]> = {
  'inbox.txt': [],
  'todo.txt': ['projects', 'contexts', 'priority', 't', 'due', 'est', 'rec', ...links],
  'projects.txt': ['projects', 'file'],
  'waitingfor.txt': ['who', 'projects', 'due'],
  'somedaymaybe.txt': ['projects', 'contexts', ...links],
  'ticklers.txt': ['t'],
  'reference.txt': links,
  'horizons.txt': ['h'],
};

const restrictedKeys: Readonly<Record<string, readonly EditableFile[]>> = {
  parent: ['todo.txt', 'horizons.txt'],
  after: ['todo.txt', 'projects.txt'],
  area: ['projects.txt'],
  t: ['todo.txt', 'ticklers.txt'],
  due: ['todo.txt', 'waitingfor.txt'],
  est: ['todo.txt'],
  rec: ['todo.txt'],
  who: ['waitingfor.txt'],
  h: ['horizons.txt'],
  from: [],
  status: [],
};

function values(record: GtdRecord | null, key: string): string[] {
  return record?.metadata.filter((field) => field.key === key).map((field) => field.value) ?? [];
}

function referencedIds(record: GtdRecord | null): string[] {
  return [...values(record, 'after').flatMap((value) => value.split(',')), ...values(record, 'parent'), ...values(record, 'area')];
}

export function incompatibleFields(record: GtdRecord | null, destination: EditableFile): Metadata[] {
  return record?.metadata.filter(({ key }) =>
    Object.hasOwn(restrictedKeys, key) && !restrictedKeys[key].includes(destination),
  ) ?? [];
}

function nativeFileFieldValue(value: string) {
  const path = decodeFileLink(value);
  return /[\r\n\u0000\u2028\u2029]/u.test(path) ? value : path;
}

export function fieldValue(record: GtdRecord | null, field: Field): string {
  switch (field) {
    case 'projects': return record?.projects.join(' ') ?? '';
    case 'contexts': return record?.contexts.join(' ') ?? '';
    case 'priority': return record?.priority ?? '';
    case 'url': return values(record, field).join('\n');
    case 'file': return values(record, field).map(nativeFileFieldValue).join('\n');
    default: return displayMetadataValue(field, values(record, field)[0] ?? '');
  }
}

function tokens(value: string): string[] {
  return value.trim().split(/\s+/u).filter(Boolean);
}

/** A validation error that belongs to one editor field, so the UI can show it there. */
export class FieldError extends Error {
  readonly field: string;
  constructor(field: string, message: string) {
    super(message);
    this.name = 'FieldError';
    this.field = field;
  }
}

/** Entries of a multi-value link field: one per line, spaces kept inside an entry. */
function linkEntries(value: string): string[] {
  return value.split(/\r?\n/u).map((entry) => entry.trim()).filter(Boolean);
}

export function draftActionContexts(
  original: readonly string[], contexts: string | undefined, energy: EnergyContext | '' | undefined,
): string {
  if (contexts === undefined && energy === undefined) return original.map((context) => `@${context}`).join(' ');

  const execution = contexts === undefined ? original.filter((context) => !isEnergyContext(context))
    : tokens(contexts).map((tag) => tag.replace(/^@/u, ''));
  if (contexts !== undefined && execution.some(isEnergyContext)) {
    throw new FieldError('contexts', 'Choose an energy level in Energy required and remove its tag from Contexts.');
  }
  const energyTags = energy === undefined ? original.filter(isEnergyContext) : energy ? [energy] : [];
  return [...execution, ...energyTags].map((context) => `@${context}`).join(' ');
}

export function projectSuggestion(description: string): string {
  return description.toLowerCase().trim().match(/[\p{L}\p{M}\p{N}]+/gu)?.join('_') ?? '';
}

type Slot = { spaces: string; token: string };

function slots(text: string): Slot[] {
  return [...text.matchAll(/(\s*)(\S+)/gu)].map((match) => ({ spaces: match[1], token: match[2] }));
}

/** Longest common subsequence of two word lists, as pairs of indexes. */
function commonWords(before: readonly string[], after: readonly string[]): Map<number, number> {
  const table = before.map(() => new Array<number>(after.length + 1).fill(0));
  table.push(new Array<number>(after.length + 1).fill(0));
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      table[i][j] = before[i] === after[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const pairs = new Map<number, number>();
  for (let i = 0, j = 0; i < before.length && j < after.length;) {
    if (before[i] === after[j]) pairs.set(i++, j++);
    else if (table[i + 1][j] >= table[i][j + 1]) i += 1;
    else j += 1;
  }
  return pairs;
}

/**
 * Replaces the description words of a record body and keeps every tag and
 * metadata token next to the word it followed. Words the user kept stay in
 * place; new words go where the user typed them.
 */
function replaceDescription(body: Slot[], words: readonly string[], file?: CollectionFile): Slot[] {
  const oldWords = body.filter((slot) => isDescriptionToken(slot.token, file)).map((slot) => slot.token);
  const pairs = commonWords(oldWords, words);
  // Anchor: index of the new word each non-description token follows (-1 = before all words).
  const anchored = new Map<number, Slot[]>();
  let seen = -1;
  let anchor = -1;
  let matchedOld = -1;
  let matchedNew = -1;
  for (const slot of body) {
    if (isDescriptionToken(slot.token, file)) {
      seen += 1;
      if (pairs.has(seen)) {
        matchedOld = seen;
        matchedNew = pairs.get(seen)!;
      }
      // An unmatched word keeps its distance from the last word that matched.
      anchor = Math.min(matchedNew + seen - matchedOld, words.length - 1);
      continue;
    }
    const group = anchored.get(anchor) ?? [];
    group.push(slot);
    anchored.set(anchor, group);
  }
  const result: Slot[] = [...(anchored.get(-1) ?? [])];
  words.forEach((word, index) => {
    result.push({ spaces: ' ', token: word });
    result.push(...(anchored.get(index) ?? []));
  });
  return result;
}

function sameItems(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && [...left].sort().join('\n') === [...right].sort().join('\n');
}

/** Removes tokens that are no longer wanted and adds new ones after the last token of the same kind. */
function replaceTokens(body: Slot[], current: readonly string[], wanted: readonly string[], belongs: (token: string) => boolean): Slot[] {
  const remaining = new Map<string, number>();
  for (const token of wanted) remaining.set(token, (remaining.get(token) ?? 0) + 1);
  const kept: Slot[] = [];
  let last = -1;
  for (const slot of body) {
    if (current.includes(slot.token) && belongs(slot.token)) {
      const left = remaining.get(slot.token) ?? 0;
      if (left === 0) continue;
      remaining.set(slot.token, left - 1);
      kept.push(slot);
      last = kept.length - 1;
    } else {
      kept.push(slot);
    }
  }
  const added = wanted.filter((token) => {
    const left = remaining.get(token) ?? 0;
    if (left === 0) return false;
    remaining.set(token, left - 1);
    return true;
  }).map((token) => ({ spaces: ' ', token }));
  kept.splice(last < 0 ? kept.length : last + 1, 0, ...added);
  return kept;
}

export function draftRecordLine(
  original: string,
  description: string,
  fields: Fields,
  creationDate?: string,
  file?: CollectionFile,
): string {
  const record = parseRecord(original, file);
  const currentDescription = description.trim();
  const contexts = fields.contexts === undefined ? record?.contexts ?? [] : tokens(fields.contexts).map((tag) => tag.replace(/^@/u, ''));
  const changed = Object.entries(fields).filter(([field, value]) =>
    (field === 'contexts' ? contexts.join(' ') : value) !== fieldValue(record, field as Field));
  if (record && currentDescription === record.description && changed.length === 0) return original;
  if (/[\r\n]/u.test(currentDescription)) throw new FieldError('description', 'Enter a description on one line.');

  const words = tokens(currentDescription);
  const misplaced = words.find((word) => !isDescriptionToken(word, file));
  if (misplaced) {
    throw new FieldError('description', `“${misplaced}” would be read as a tag or field. Use the separate fields, or edit the plain-text line.`);
  }

  const priority = fields.priority ?? record?.priority;
  const date = record?.creationDate ?? record?.invalidLeadingDates?.creationDate ?? creationDate;
  const prefixLength = record ? original.length - recordBody(original, record).length : 0;
  let body = slots(original.slice(prefixLength));
  if (!record || currentDescription !== record.description) body = replaceDescription(body, words, file);

  for (const [field, value] of changed) {
    if (field === 'priority') continue;
    if (field === 'projects') {
      const wanted = tokens(value).map((tag) => `+${tag.replace(/^\+/u, '')}`);
      const current = (record?.projects ?? []).map((tag) => `+${tag}`);
      if (!sameItems(current, wanted)) body = replaceTokens(body, current, wanted, isProjectToken);
      continue;
    }
    if (field === 'contexts') {
      const wanted = contexts.map((tag) => `@${tag}`);
      const current = (record?.contexts ?? []).map((tag) => `@${tag}`);
      if (!sameItems(current, wanted)) body = replaceTokens(body, current, wanted, isContextToken);
      continue;
    }
    const stored = values(record, field);
    const current = stored.map((entry) => `${field}:${entry}`);
    const entries = (field === 'url' || field === 'file' ? linkEntries(value) : [value.trim()].filter(Boolean))
      .map((entry) => {
        if (field !== 'file') {
          if (field !== 'who' && field !== 'url' && /\s/u.test(entry)) {
            throw new FieldError(field, `The ${field}: value must be a single token.`);
          }
          return `${field}:${encodeMetadataValue(field, entry)}`;
        }
        const index = stored.findIndex((value) => nativeFileFieldValue(value) === entry);
        // Keep the original spelling of a retained file link, including legacy escapes.
        if (index >= 0) return `file:${stored.splice(index, 1)[0]}`;
        return `file:${encodeMetadataValue('file', entry)}`;
      });
    if (field === 'url' || field === 'file') {
      if (!sameItems(current, entries)) body = replaceTokens(body, current, entries, (token) => metadataToken(token)?.key === field);
      continue;
    }
    // Single-value field: change its first occurrence and leave any later copy as it is. A start or due date set in
    // the editor replaces every copy, because the editor shows one date and duplicates block the item (2026-12-13).
    const first = body.findIndex((slot) => metadataToken(slot.token)?.key === field);
    if (first < 0) {
      if (entries.length) body.push({ spaces: ' ', token: entries[0] });
    } else if (entries.length) {
      body[first] = { ...body[first], token: entries[0] };
    } else {
      body.splice(first, 1);
    }
    if (first >= 0 && (field === 't' || field === 'due')) {
      body = body.filter((slot, index) => (entries.length > 0 && index <= first) || metadataToken(slot.token)?.key !== field);
    }
  }

  const text = body.map(({ spaces, token }, index) => (index === 0 ? '' : spaces || ' ') + token).join('');
  const raw = [priority && `(${priority})`, date, text].filter(Boolean).join(' ');
  const edited = parseRecord(raw, file);
  if (edited?.description !== words.join(' ')) {
    throw new FieldError('description', 'Use the separate fields for tags and metadata, or edit the plain-text line.');
  }
  return raw;
}

function updateLine(text: string, index: number, raw?: string): string {
  const document = parseDocument(text);
  if (raw === undefined) document.lines.splice(index, 1);
  else document.lines[index] = { ...document.lines[index], raw, record: parseRecord(raw) };
  return serializeDocument(document);
}

function validateFields(record: GtdRecord, destination: EditableFile, previous: GtdRecord | null, moving: boolean) {
  for (const field of ['t', 'due', 'h', 'est', 'rec', 'who'] as const) {
    const entries = values(record, field);
    const changed = entries[0] !== values(previous, field)[0];
    if (!changed && previous && !moving) continue;
    // Only the first occurrence counts; later copies stay in the line untouched.
    const [value] = entries;
    if ((destination === 'ticklers.txt' && field === 't' || destination === 'horizons.txt' && field === 'h') && !value) {
      throw new FieldError(field, field === 't' ? 'Enter a reminder date.' : 'Select a horizon.');
    }
    if (!value) continue;
    if ((field === 't' || field === 'due') && !isCalendarDate(value)) throw new FieldError(field, `Enter a valid ${field === 't' ? 'start' : 'due'} date.`);
    if (field === 'h' && !/^[2-5]$/u.test(value)) throw new FieldError('h', 'Select a horizon from 2 to 5.');
    if (field === 'est' && !/^[1-9]\d*[mh]$/u.test(value)) throw new FieldError('est', 'Enter an estimate such as 30m or 2h.');
    if (field === 'rec' && !parseRecurrence(value)) throw new FieldError('rec', 'Enter a repeat interval such as 1w or +1m.');
  }
  const recurrence = values(record, 'rec')[0];
  if (recurrence?.startsWith('+') && !values(record, 't').length && !values(record, 'due').length &&
      (moving || recurrence !== values(previous, 'rec')[0] || values(previous, 't').length || values(previous, 'due').length)) {
    throw new FieldError('rec', 'Scheduled repetition requires a start or due date.');
  }
}

function validateRelationships(
  record: GtdRecord,
  previous: GtdRecord | null,
  destination: EditableFile,
  others: LocatedRecord[],
) {
  const ownIds = new Set(values(record, 'id'));
  const identities = indexIdentities(others);
  for (const key of ['parent', 'after', 'area'] as const) {
    const changed = values(record, key);
    const old = values(previous, key);
    if (sameItems(changed, old)) continue;
    if (changed.length > 1) throw new FieldError(key, `The ${key}: field accepts one entry.`);
    const targets = changed.flatMap((entry) => key === 'after' ? entry.split(',') : [entry]);
    if (key === 'after' && targets.some((id) => !validRecordId(id))) {
      throw new FieldError(key, 'Choose prerequisites with valid record IDs.');
    }
    const oldIds = new Set(old.flatMap((entry) => key === 'after' ? entry.split(',') : [entry]));
    for (const id of targets) {
      if (ownIds.has(id)) throw new FieldError(key, `The ${key}: relationship would create a cycle.`);
      if (oldIds.has(id)) continue;
      if (!validRecordId(id)) throw new FieldError(key, `Choose a valid record ID for ${key}:.`);
      const match = id && identities.resolve(id);
      if (!match) throw new FieldError(key, `Choose an existing, unique ${key === 'parent' ? 'parent' : 'prerequisite'} ID.`);
      if (key === 'area' && (destination !== 'projects.txt' || horizonLevel(match) !== 2)) {
        throw new FieldError(key, 'Choose an area of focus at horizon 2.');
      }
      if (key === 'parent') {
        if (destination === 'horizons.txt') {
          const current = horizonLevel({ file: destination, record });
          const target = horizonLevel(match);
          if (!current || !target || target <= current) throw new FieldError(key, 'Choose a higher horizon as the parent.');
        } else if (destination !== 'todo.txt' || match.file !== 'todo.txt' || match.record.status !== 'open') {
          throw new FieldError(key, 'Choose an open action as the parent.');
        }
      }
      if (key === 'after' && match.record.status !== 'completed' &&
        match.file !== 'todo.txt' && match.file !== 'projects.txt' && match.file !== 'waitingfor.txt' && match.file !== 'done.txt') {
        throw new FieldError(key, 'Choose an action, project or waiting item as the prerequisite.');
      }
    }
  }
}

function replaceMetadata(raw: string, key: 'after' | 'parent' | 'area', value: string): string {
  const token = value ? `${key}:${value}` : '';
  let replaced = false;
  const updated = raw.replace(/(\s*)(\S+)/gu, (match, spaces: string, field: string) => {
    if (metadataToken(field)?.key !== key) return match;
    if (replaced || !token) return '';
    replaced = true;
    return spaces + token;
  });
  return token && !replaced ? withToken(updated, token) : updated;
}

function withToken(raw: string, token: string): string {
  const content = raw.trimEnd();
  return `${content} ${token}${raw.slice(content.length)}`;
}

export function changeRecordFileLink(raw: string, path: string, action: 'link' | 'unlink'): string {
  const encoded = fileLinkForPath(path);
  if (!encoded) throw new FieldError('file', 'Use a valid collection-relative file path.');

  let found = false;
  const withoutLink = rewriteTokens(raw, (token) => {
    const metadata = metadataToken(token);
    if (found || metadata?.key !== 'file' || attachmentPath(metadata.value) !== path) return token;
    found = true;
    return action === 'unlink' ? null : token;
  });
  return action === 'link' && !found ? withToken(raw, `file:${encoded}`) : withoutLink;
}

function allocateLinks(
  collection: Collection,
  raw: string,
  source: Source | undefined,
  destination: EditableFile,
  links: RelationshipDraft,
) {
  const records = readRecords(collection);
  const byKey = new Map(records.map((row) => [recordKey(row), row]));
  const identities = indexIdentities(records);
  const draft = parseRecord(raw, destination);
  const explicitIds = new Set([...values(draft, 'id'), ...referencedIds(draft)]);
  for (const target of [links.parent, links.area, ...links.after ?? []]) {
    if (target && 'id' in target) explicitIds.add(target.id);
  }
  const allocated = new Map<string, string>();
  const next = { ...collection };

  function targetId(target: RelationshipTarget, key: 'parent' | 'after' | 'area') {
    if ('id' in target) return target.id;
    const identity = recordKey(target);
    if (source && recordKey(source) === identity) throw new FieldError(key, 'An item cannot refer to itself.');
    const row = byKey.get(identity);
    if (!row || row.raw !== target.raw) throw new FieldError(key, 'A related item has changed. Reopen this editor.');
    if (key === 'parent' && destination === 'todo.txt' && (row.file !== 'todo.txt' || row.record.status !== 'open')) {
      throw new FieldError(key, 'Choose an open action as the parent.');
    }
    if ((key === 'area' || (key === 'parent' && destination === 'horizons.txt')) && row.file !== 'horizons.txt') {
      throw new FieldError(key, 'Choose a record from Horizons.');
    }
    if (key === 'after' && row.file !== 'todo.txt' && row.file !== 'projects.txt' && row.file !== 'waitingfor.txt') {
      throw new FieldError(key, 'Choose an action, project or waiting item as the prerequisite.');
    }
    if (identities.issue(row)) throw new FieldError(key, identities.issue(row) ?? '');
    const [existingId] = values(row.record, 'id');
    if (existingId) return existingId;
    const assigned = allocated.get(identity);
    if (assigned) return assigned;
    const id = newRecordId((candidate) => identities.isReserved(candidate) || explicitIds.has(candidate), row.file);
    allocated.set(identity, id);
    explicitIds.add(id);
    next[row.file] = updateLine(next[row.file], row.line, withToken(row.raw, `id:${id}`));
    return id;
  }

  if (links.parent !== undefined) raw = replaceMetadata(raw, 'parent', links.parent ? targetId(links.parent, 'parent') : '');
  if (links.area !== undefined) raw = replaceMetadata(raw, 'area', links.area ? targetId(links.area, 'area') : '');
  if (links.after !== undefined) {
    const ids = [...new Set(links.after.map((target) => targetId(target, 'after')))];
    raw = replaceMetadata(raw, 'after', ids.join(','));
  }
  return { collection: next, raw };
}

/** A sync may have moved the record to another line while the editor was open. */
function relocateSource(collection: Collection, source: Source): Source {
  const located = locateSelection(readRecords(collection), source);
  if (!located) {
    throw new Error('This item has changed on another device. Your changes are still in the editor; reopen the item to see the new version.');
  }
  return { file: located.file, line: located.line, raw: located.raw };
}

function validateRecordIdentity(record: GtdRecord, previous: GtdRecord | null, destination: CollectionFile,
  others: readonly LocatedRecord[], movingFrom?: CollectionFile) {
  const ids = values(record, 'id');
  const oldIds = values(previous, 'id');
  if (ids.join('\n') !== oldIds.join('\n')) {
    const identities = indexIdentities(others);
    if (oldIds.length === 1 && !identities.has(oldIds[0])) throw new Error('Keep the existing record ID.');
    if (ids.length !== 1 || identities.has(ids[0])) throw new Error('Use one unique record ID.');
    const [id] = ids;
    if (!oldIds.includes(id)) {
      if (!validNewRecordId(id, destination)) throw new Error('Use a valid ID prefix for this list followed by digits.');
      if (identities.isReserved(id) || referencedIds(previous).includes(id) || referencedIds(record).includes(id)) {
        throw new Error('Choose an ID that no record still refers to.');
      }
    }
  }
  if (movingFrom === 'todo.txt' && ids.some((id) => validRecordId(id) &&
    others.some((row) => row.file === 'todo.txt' && row.record.status === 'open' && values(row.record, 'parent').includes(id)),
  )) throw new Error('Resolve the open subtask relationships before moving this action.');
}

function renameOpenProjectReferences(next: Collection, source: Source | undefined, oldTag: string, tag: string) {
  for (const file of editableFiles) {
    const document = parseDocument(next[file]);
    let changed = false;
    document.lines = document.lines.map((line, index) => {
      if (file === source?.file && index === source.line) return line;
      if (line.record?.status !== 'open' || !line.record.projects.includes(oldTag) ||
        (file === 'todo.txt' && line.record.projects.length !== 1)) return line;
      const updated = line.raw.replace(/\S+/gu, (token) => token === `+${oldTag}` ? `+${tag}` : token);
      changed = true;
      return { ...line, raw: updated, record: parseRecord(updated) };
    });
    if (changed) next[file] = serializeDocument(document);
  }
}

function validateSavedRelationships(next: Collection, destination: EditableFile, source: Source | undefined,
  record: GtdRecord, previous: GtdRecord | null, moving: boolean) {
  if (destination !== 'todo.txt' && destination !== 'projects.txt') return;
  const relationshipChanged = moving || !previous || ['parent', 'after', 'id'].some((key) =>
    values(record, key).join('\n') !== values(previous, key).join('\n'),
  ) || record.projects.join('\n') !== previous.projects.join('\n');
  if (!relationshipChanged) return;

  const line = source && !moving ? source.line : parseDocument(next[destination]).lines.length - 1;
  const savedKey = recordKey({ file: destination, line });
  const graph = analyzeRelationships(readRecords(next));
  if (graph.parentCycles.has(savedKey)) throw new FieldError('parent', 'This relationship would create a cycle.');
  if (graph.dependencyCycles.has(savedKey)) throw new FieldError('after', 'This relationship would create a cycle.');
}

export function saveRecord(collection: Collection, options: {
  destination: EditableFile;
  raw: string;
  source?: Source;
  removeIncompatible?: boolean;
  links?: RelationshipDraft;
  newProjects?: readonly string[];
}): Collection {
  const { destination } = options;
  let { raw } = options;
  const source = options.source && relocateSource(collection, options.source);
  const sourceLine = source && parseDocument(collection[source.file], source.file).lines[source.line];
  if (source && (source.file === 'done.txt' || sourceLine?.raw !== source.raw || sourceLine.record?.status !== 'open')) {
    throw new Error('This item has changed. Reopen it from the list.');
  }
  const previous = sourceLine?.record ?? null;
  const moving = !!source && source.file !== destination;
  if (moving && !canMoveRecordTo(source.file, destination)) {
    if (source.file === 'projects.txt') throw new Error('Move the project to Someday / Maybe to defer it, or complete or cancel it to archive it.');
    throw new Error('Use the Projects field to link this item to a project.');
  }
  const taskProjects = parseRecord(raw)?.projects ?? [];
  for (const project of options.newProjects ?? []) {
    const tag = parseRecord(project)?.projects[0];
    if (tag && taskProjects.includes(tag)) collection = saveRecord(collection, { destination: 'projects.txt', raw: project });
  }
  if (options.links && (options.links.parent !== undefined || options.links.after !== undefined || options.links.area !== undefined)) {
    const linked = allocateLinks(collection, raw, source, destination, options.links);
    collection = linked.collection;
    raw = linked.raw;
  }
  let record = parseRecord(raw, destination);
  if (/[\r\n]/u.test(raw) || record?.status !== 'open' || !record.description) {
    throw new FieldError('description', 'Enter an open record with a description on one line.');
  }
  const unsupported = incompatibleFields(record, destination).filter(({ key, value }) =>
    moving || !values(previous, key).includes(value),
  );
  if (unsupported.length) {
    if (!moving || !options.removeIncompatible) {
      throw new Error(`Confirm removal of fields that ${listNames[destination]} does not support.`);
    }
    const fields = new Set(unsupported.map(({ key, value }) => `${key}:${value}`));
    raw = raw.replace(/\s*\S+/gu, (token) => fields.has(token.trim()) ? '' : token);
    record = parseRecord(raw, destination)!;
  }
  const invalidDate = record.invalidLeadingDates?.creationDate;
  const previousInvalidDate = previous?.invalidLeadingDates?.creationDate;
  if (moving && (record.creationDate !== previous?.creationDate || invalidDate !== previousInvalidDate)) {
    throw new Error('Keep the original creation date when moving an item.');
  }
  if (invalidDate && invalidDate !== previousInvalidDate) {
    throw new Error(`The creation date ${invalidDate} does not exist.`);
  }
  const records = readRecords(collection);
  const others = records.filter(({ file, line }) => !source || source.file !== file || source.line !== line);
  validateRecordIdentity(record, previous, destination, others, moving ? source.file : undefined);
  validateFields(record, destination, previous, moving);
  validateRelationships(record, previous, destination, others);
  if (destination === 'todo.txt' && record.projects.length > 1 &&
    (moving || !sameItems(record.projects, previous?.projects ?? []))) {
    throw new FieldError('projects', 'Choose at most one project for this action.');
  }
  const tag = record.projects[0];
  if (destination === 'projects.txt' && !tag) throw new FieldError('projects', 'Enter a project tag.');
  if (destination === 'projects.txt' && record.projects.length !== 1) throw new FieldError('projects', 'Enter exactly one project tag.');
  const oldTag = source?.file === 'projects.txt' && destination === 'projects.txt' ? previous?.projects[0] : undefined;
  if (destination === 'projects.txt' && tag !== oldTag && others.some((row) =>
    row.file === 'projects.txt' && row.record.status === 'open' && row.record.projects[0] === tag,
  )) throw new FieldError('projects', 'Choose a project tag that is not already in use.');

  const next = { ...collection };
  if (source && !moving) next[source.file] = updateLine(collection[source.file], source.line, raw);
  else {
    if (source) next[source.file] = updateLine(collection[source.file], source.line);
    next[destination] = appendLine(collection[destination], raw);
  }
  if (oldTag && oldTag !== tag) {
    const shared = others.some((row) =>
      row.file === 'projects.txt' && row.record.status === 'open' && row.record.projects.includes(oldTag));
    if (!shared && previous?.projects.length === 1) renameOpenProjectReferences(next, source, oldTag, tag);
  }
  validateSavedRelationships(next, destination, source, record, previous, moving);
  return next;
}
