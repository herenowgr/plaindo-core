// SPDX-License-Identifier: BSD-3-Clause
import { collectionFiles } from './document.ts';
import type { CollectionFile } from './document.ts';
import { parseDocument } from '../parser/parseDocument.ts';

export type Collection = Record<CollectionFile, string>;

export function emptyCollection(): Collection {
  return {
    'inbox.txt': '',
    'todo.txt': '',
    'projects.txt': '',
    'waitingfor.txt': '',
    'somedaymaybe.txt': '',
    'ticklers.txt': '',
    'reference.txt': '',
    'horizons.txt': '',
    'done.txt': '',
  };
}

export function readRecords(collection: Collection) {
  return collectionFiles.flatMap((file) =>
    parseDocument(collection[file]).lines.flatMap(({ raw, record }, line) =>
      record ? [{ file, line, raw, record }] : [],
    ),
  );
}

export type LocatedRecord = ReturnType<typeof readRecords>[number];

export function localDate(now = new Date()): string {
  const year = String(now.getFullYear()).padStart(4, '0');
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
