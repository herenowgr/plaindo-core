// SPDX-License-Identifier: MIT
import type {
  CollectionFile,
  GtdDocument,
  GtdRecord,
  LineEnding,
} from '../models/document.ts';
import { datePattern, isCalendarDate, isContextToken, isProjectToken, metadataToken } from './tokens.ts';
import { validRecordId } from '../rules/relationships.ts';

const priorityPattern = /^\(([A-Z])\)$/u;

export function parseRecord(raw: string, file?: CollectionFile): GtdRecord | null {
  const tokens = raw.match(/\S+/gu);
  if (!tokens) {
    return null;
  }

  const record: GtdRecord = {
    status: 'open',
    description: '',
    projects: [],
    contexts: [],
    metadata: [],
  };
  let position = 0;

  if (raw.startsWith('x ')) {
    record.status = 'completed';
    position += 1;
  }
  const priority = priorityPattern.exec(tokens[position] ?? '');
  if (priority) {
    record.priority = priority[1];
    position += 1;
  }
  const dateFields = record.status === 'completed' ? ['closureDate', 'creationDate'] as const : ['creationDate'] as const;
  for (const field of dateFields) {
    const token = tokens[position];
    if (!token || !datePattern.test(token)) break;
    position += 1;
    if (isCalendarDate(token)) record[field] = token;
    else (record.invalidLeadingDates ??= {})[field] = token;
  }

  const description: string[] = [];
  for (const token of tokens.slice(position)) {
    const metadata = metadataToken(token, file);
    if (isProjectToken(token)) {
      record.projects.push(token.slice(1));
    } else if (isContextToken(token)) {
      record.contexts.push(token.slice(1));
    } else if (metadata) {
      record.metadata.push(metadata);
      if (record.status === 'completed' && metadata.key === 'status' && metadata.value === 'cancelled') {
        record.status = 'cancelled';
      }
    } else {
      description.push(token);
    }
  }

  if (record.metadata.filter(({ key }) => key === 'status').length > 1) {
    record.statusWarning = 'More than one status field';
  }
  const relationship = file === 'projects.txt' ? 'area' : file === 'todo.txt' || file === 'horizons.txt' ? 'parent' : undefined;
  const invalid = record.metadata.find(({ key, value }) => key === relationship && !validRecordId(value));
  if (invalid) record.relationshipWarning = `Invalid ${invalid.key} ID: ${invalid.value}`;
  record.description = description.join(' ');
  return record;
}

export function parseDocument(text: string, file?: CollectionFile): GtdDocument {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const document: GtdDocument = { bom, lines: [] };
  let start = bom.length;
  for (const match of text.matchAll(/\r\n|\n|\r/gu)) {
    const raw = text.slice(start, match.index);
    document.lines.push({
      raw,
      ending: match[0] as LineEnding,
      record: parseRecord(raw, file),
    });
    start = match.index + match[0].length;
  }

  if (start < text.length) {
    const raw = text.slice(start);
    document.lines.push({ raw, ending: '', record: parseRecord(raw, file) });
  }

  return document;
}
