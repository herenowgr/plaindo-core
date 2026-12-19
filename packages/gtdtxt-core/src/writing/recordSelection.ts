// SPDX-License-Identifier: MIT
import type { LocatedRecord } from '../models/collection.ts';
import { locateSelection, recordKey } from '../rules/relationships.ts';

export type Selection = Pick<LocatedRecord, 'file' | 'line' | 'raw'>;

export function currentRecord(records: LocatedRecord[], selection: Selection): LocatedRecord {
  const row = locateSelection(records, selection);
  if (!row) throw new Error('This item has changed. Reopen it from the list.');
  return row;
}

export function projectMembers(records: LocatedRecord[], project: LocatedRecord) {
  const [tag] = project.record.projects;
  if (!tag || project.record.projects.length !== 1) throw new Error('Give the project exactly one identifying tag first.');
  if (records.some((row) => row.file === 'projects.txt' && row.record.status === 'open' &&
    recordKey(row) !== recordKey(project) && row.record.projects[0] === tag)) {
    throw new Error('Resolve the duplicate project tag first.');
  }
  const members = records.filter((row) =>
    row.record.status === 'open' && row.file !== 'done.txt' && recordKey(row) !== recordKey(project) &&
    row.record.projects.includes(tag) && (row.file !== 'todo.txt' || row.record.projects.length === 1),
  );
  const exclusive = members.filter((row) =>
    (row.file === 'todo.txt' || row.file === 'waitingfor.txt') && row.record.projects.every((value) => value === tag),
  );
  return { tag, members, exclusive };
}
