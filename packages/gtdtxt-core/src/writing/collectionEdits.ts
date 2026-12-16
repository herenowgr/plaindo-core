// SPDX-License-Identifier: BSD-3-Clause
import { readRecords } from '../models/collection.ts';
import type { Collection } from '../models/collection.ts';
import { collectionFiles } from '../models/document.ts';
import { parseDocument, parseRecord } from '../parser/parseDocument.ts';
import { recordKey } from '../rules/relationships.ts';
import { serializeDocument } from '../serializer/serializeDocument.ts';

export type Changes = Map<string, string | null>;

export function appendLine(text: string, raw: string): string {
  return appendLines(text, [raw]);
}

export function appendLines(text: string, lines: readonly string[]): string {
  if (!lines.length) return text;
  const document = parseDocument(text);
  const ending = document.lines.find((line) => line.ending)?.ending || '\n';
  const last = document.lines.at(-1);
  const added = lines.join(ending);
  if (last?.ending) return text + added + ending;
  return text + (last ? ending : '') + added;
}

export function applyChanges(collection: Collection, changes: Changes): Collection {
  const next = { ...collection };
  for (const file of collectionFiles) {
    if (![...changes.keys()].some((key) => key.startsWith(`${file}:`))) continue;
    const document = parseDocument(collection[file]);
    document.lines = document.lines.flatMap((line, index) => {
      const raw = changes.get(recordKey({ file, line: index }));
      if (raw === null) return [];
      return [raw === undefined ? line : { ...line, raw, record: parseRecord(raw) }];
    });
    next[file] = serializeDocument(document);
  }
  return next;
}

export function replaceContextTag(raw: string, from: string, to: string): string {
  return raw.replace(/\S+/gu, (token) => token === `@${from}` ? `@${to}` : token);
}

export function renameContextTag(collection: Collection, from: string, to: string): Collection {
  const changes = new Map(readRecords(collection).filter(({ record }) => record.contexts.includes(from))
    .map((row) => [recordKey(row), replaceContextTag(row.raw, from, to)]));
  return applyChanges(collection, changes);
}
