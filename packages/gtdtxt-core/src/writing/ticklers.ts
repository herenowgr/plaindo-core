// SPDX-License-Identifier: BSD-3-Clause
import { isCalendarDate, readRecords } from '../models/collection.ts';
import type { Collection } from '../models/collection.ts';
import { parseDocument } from '../parser/parseDocument.ts';
import { indexIdentities, metadataValues, recordKey } from '../rules/relationships.ts';
import { omitMetadata } from '../serializer/recordText.ts';
import { appendLines, applyChanges } from './collectionEdits.ts';
import type { Changes } from './collectionEdits.ts';

export type TicklerHold = { date: string; lines: string[] };
const consumed = new Set(['t']);

export function holdRestoredTicklers(date: string, lines: string[], previous?: TicklerHold): TicklerHold {
  return { date, lines: [...(previous?.date === date ? previous.lines : []), ...lines] };
}

export function retainedTicklerHold(collection: Collection, today: string, hold?: TicklerHold): TicklerHold | undefined {
  if (!hold || hold.date !== today) return;
  const counts = new Map<string, number>();
  for (const { raw } of parseDocument(collection['ticklers.txt']).lines) {
    counts.set(raw, (counts.get(raw) ?? 0) + 1);
  }
  const lines = hold.lines.filter((raw) => {
    const count = counts.get(raw) ?? 0;
    if (!count) return false;
    counts.set(raw, count - 1);
    return true;
  });
  if (lines.length) return { date: hold.date, lines };
}

export function activateTicklers(collection: Collection, today: string, hold?: TicklerHold) {
  if (!isCalendarDate(today)) throw new Error('Invalid tickler activation date.');
  const records = readRecords(collection);
  const identities = indexIdentities(records);
  const remaining = new Map<string, number>();
  if (hold?.date === today) {
    for (const raw of hold.lines) remaining.set(raw, (remaining.get(raw) ?? 0) + 1);
  }
  const activated: string[] = [];
  const inbox: string[] = [];
  const changes: Changes = new Map();
  for (const row of records) {
    if (row.file !== 'ticklers.txt' || row.record.status !== 'open' || !row.record.description || identities.issue(row)) continue;
    const dates = metadataValues(row, 't');
    const [date] = dates;
    if (dates.length !== 1 || !isCalendarDate(date) || date > today) continue;
    const suppressed = remaining.get(row.raw) ?? 0;
    if (suppressed) {
      remaining.set(row.raw, suppressed - 1);
      continue;
    }
    changes.set(recordKey(row), null);
    inbox.push(omitMetadata(row.raw, consumed));
    activated.push(row.raw);
  }
  if (!activated.length) return { collection, activated };
  const next = applyChanges(collection, changes);
  next['inbox.txt'] = appendLines(next['inbox.txt'], inbox);
  return { collection: next, activated };
}
