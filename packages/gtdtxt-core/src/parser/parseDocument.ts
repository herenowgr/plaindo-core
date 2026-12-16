// SPDX-License-Identifier: BSD-3-Clause
import type {
  GtdDocument,
  GtdRecord,
  LineEnding,
} from '../models/document.ts';
import { isContextToken, isProjectToken, metadataToken } from './tokens.ts';

const datePattern = /^\d{4}-\d{2}-\d{2}$/u;
const priorityPattern = /^\(([A-Z])\)$/u;

export function parseRecord(raw: string): GtdRecord | null {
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
    if (datePattern.test(tokens[position] ?? '')) {
      record.closureDate = tokens[position++];
    }
  } else {
    const priority = priorityPattern.exec(tokens[position]);
    if (priority) {
      record.priority = priority[1];
      position += 1;
    }
  }

  if (datePattern.test(tokens[position] ?? '')) {
    record.creationDate = tokens[position++];
  }

  const description: string[] = [];
  for (const token of tokens.slice(position)) {
    const metadata = metadataToken(token);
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

  record.description = description.join(' ');
  return record;
}

export function parseDocument(text: string): GtdDocument {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const document: GtdDocument = { bom, lines: [] };
  let start = bom.length;
  for (const match of text.matchAll(/\r\n|\n|\r/gu)) {
    const raw = text.slice(start, match.index);
    document.lines.push({
      raw,
      ending: match[0] as LineEnding,
      record: parseRecord(raw),
    });
    start = match.index + match[0].length;
  }

  if (start < text.length) {
    const raw = text.slice(start);
    document.lines.push({ raw, ending: '', record: parseRecord(raw) });
  }

  return document;
}
