// SPDX-License-Identifier: MIT
import { readRecords } from '../models/collection.ts';
import type { Collection, LocatedRecord } from '../models/collection.ts';
import { indexIdentities, metadataValues, recordKey, validRecordId } from '../rules/relationships.ts';
import { rewriteTokens } from '../serializer/recordText.ts';
import { applyChanges } from './collectionEdits.ts';
import type { Changes } from './collectionEdits.ts';
import { currentRecord, projectMembers } from './recordSelection.ts';
import type { Selection } from './recordSelection.ts';

function deletionReferences(records: LocatedRecord[], row: LocatedRecord) {
  const ids = new Set(metadataValues(row, 'id'));
  const after: string[] = [];
  const children: string[] = [];
  for (const item of records) {
    const key = recordKey(item);
    if (key === recordKey(row)) continue;
    if (metadataValues(item, 'after').some((value) => value.split(',').some((id) => ids.has(id)))) after.push(key);
    if (metadataValues(item, 'parent').some((id) => validRecordId(id) && ids.has(id))) children.push(key);
  }
  if ((after.length || children.length) && indexIdentities(records).issue(row)) {
    throw new Error('Resolve the ambiguous ID before deleting a referenced item.');
  }
  return { ids, after, children };
}

export function deletionImpact(collection: Collection, selection: Selection) {
  const records = readRecords(collection);
  const row = currentRecord(records, selection);
  if (row.file !== 'done.txt' && row.record.status !== 'open') throw new Error('Archive this closed item before deleting it.');
  const { after, children } = deletionReferences(records, row);
  const projectLinks = row.file === 'projects.txt' ? projectMembers(records, row).members.length : 0;
  return { prerequisites: after.length, children: children.length, projectLinks };
}

export function deleteRecord(collection: Collection, selection: Selection, removeReferences = false): Collection {
  const records = readRecords(collection);
  const row = currentRecord(records, selection);
  if (row.file !== 'done.txt' && row.record.status !== 'open') throw new Error('Archive this closed item before deleting it.');
  const { ids, after, children } = deletionReferences(records, row);
  const project = row.file === 'projects.txt' ? projectMembers(records, row) : undefined;
  const tag = project?.tag;
  if ((after.length || children.length || project?.members.length) && !removeReferences) {
    throw new Error('Confirm deleting the item and removing its links.');
  }
  const projectLinks = new Set(project?.members.map(recordKey));
  const affected = new Set([...after, ...children, ...projectLinks]);
  const changes: Changes = new Map([[recordKey(row), null]]);
  for (const item of records) {
    const key = recordKey(item);
    if (!affected.has(key)) continue;
    const updated = rewriteTokens(item.raw, (token) => {
      if (token.startsWith('parent:') && validRecordId(token.slice(7)) && ids.has(token.slice(7))) return null;
      if (token.startsWith('after:')) {
        const references = token.slice(6).split(',');
        if (!references.some((id) => ids.has(id))) return token;
        const remaining = references.filter((id) => !ids.has(id));
        return remaining.length ? `after:${remaining.join(',')}` : null;
      }
      if (projectLinks.has(key) && token === `+${tag}`) return null;
      return token;
    });
    changes.set(key, updated);
  }
  return applyChanges(collection, changes);
}
