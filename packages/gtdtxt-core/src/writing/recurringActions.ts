// SPDX-License-Identifier: BSD-3-Clause
import { isCalendarDate } from '../models/collection.ts';
import { weeklyReview, weeklyReviewDate, weeklyReviewRun } from '../models/weeklyReview.ts';
import type { LocatedRecord } from '../models/collection.ts';
import { dependencyIds, indexIdentities, metadataValues, newRecordId, recordKey } from '../rules/relationships.ts';
import { nextOccurrenceDates, parseRecurrence, RecurrenceDateRangeError, shiftCalendarDays } from '../rules/recurrence.ts';
import type { Recurrence } from '../rules/recurrence.ts';
import { metadataToken } from '../parser/tokens.ts';
import { archiveFields, rewriteTokens, stripPrefix } from '../serializer/recordText.ts';

export type OccurrenceProof = { archived: string; next: string[] };

// Single-value fields use their first occurrence; later copies stay in the line.
function oneValue(row: LocatedRecord, key: string): string | undefined {
  return metadataValues(row, key)[0];
}

/**
 * Why completing this record will not create a next occurrence, if it has a
 * `rec:` that cannot repeat. Completion is never blocked by this: the record
 * closes and the `rec:` field stays in the archived line.
 */
export function recurrenceIssue(row: LocatedRecord, completedOn?: string, descendants?: readonly LocatedRecord[]): string | undefined {
  return recurrenceProblem(row, completedOn, descendants)?.message;
}

/** A short label for the list row, and the full explanation for the completion panel. */
export function recurrenceProblem(row: LocatedRecord, completedOn?: string, descendants: readonly LocatedRecord[] = []):
  { label: string; message: string } | undefined {
  const value = oneValue(row, 'rec');
  if (value === undefined) return;
  const schedule = parseRecurrence(value);
  if (!schedule) {
    return { label: `Repeat rec:${value} not supported`,
      message: `The repeat interval rec:${value} is not supported. No next occurrence will be created.` };
  }
  if (row.file !== 'todo.txt' || metadataValues(row, 'parent').length) {
    return { label: 'Subtasks do not repeat', message: 'Only main actions repeat. No next occurrence will be created for this subtask.' };
  }
  if (metadataValues(row, 't').length > 1 || metadataValues(row, 'due').length > 1) {
    return { label: 'Repeat date not clear', message: 'This item has more than one start or due date. No next occurrence will be created.' };
  }
  const dates = { t: oneValue(row, 't'), due: oneValue(row, 'due') };
  if (Object.values(dates).some((date) => date && !isCalendarDate(date))) {
    return { label: 'Repeat date not valid', message: 'The start or due date is not valid. No next occurrence will be created.' };
  }
  if (schedule.scheduled && !dates.t && !dates.due) {
    return { label: 'Strict repeat needs a start or due date',
      message: 'This strict repeat has no start or due date. No next occurrence will be created.' };
  }
  if (completedOn && isCalendarDate(completedOn)) {
    try {
      const { shift } = projectRoot(row, completedOn, schedule, weeklyReview(row));
      for (const child of descendants) projectChild(child, shift);
    } catch (error) {
      if (error instanceof RecurrenceDateRangeError) {
        return { label: 'Repeat date out of range',
          message: 'The next repeat date is outside the supported range. No next occurrence will be created.' };
      }
      // Other issues in the tree are validated when preparing the successor.
    }
  }
}

function actionDates(row: LocatedRecord) {
  if (metadataValues(row, 't').length > 1 || metadataValues(row, 'due').length > 1) {
    throw new Error('Keep one start date and one due date first.');
  }
  const dates = { t: oneValue(row, 't'), due: oneValue(row, 'due') };
  if (Object.values(dates).some((value) => value && !isCalendarDate(value))) {
    throw new Error('Resolve the invalid recurrence date first.');
  }
  return dates;
}

function projectRoot(root: LocatedRecord, completedOn: string, schedule: Recurrence, review: ReturnType<typeof weeklyReview>) {
  const projected = nextOccurrenceDates(actionDates(root), completedOn, schedule);
  if (!review || (projected.dates.due ?? projected.dates.t!) > completedOn) return projected;
  const date = weeklyReviewDate(completedOn, review.day, true);
  const shift = (Date.parse(date) - Date.parse(review.date)) / 86_400_000;
  return { dates: { t: date, due: projected.dates.due ? date : undefined }, shift };
}

function projectChild(row: LocatedRecord, shift: number) {
  const prior = actionDates(row);
  return {
    t: prior.t && shiftCalendarDays(prior.t, shift),
    due: prior.due && shiftCalendarDays(prior.due, shift),
  };
}

export function cloneRecurringTree(
  root: LocatedRecord,
  descendants: readonly LocatedRecord[],
  records: readonly LocatedRecord[],
  completedOn: string,
): string[] {
  const schedule = parseRecurrence(oneValue(root, 'rec') ?? '');
  if (!schedule) throw new Error('Resolve the invalid repeat interval before completing this action.');
  if (root.file !== 'todo.txt' || metadataValues(root, 'parent').length) {
    throw new Error('Only root actions can repeat.');
  }

  const identities = indexIdentities(records);
  const tree = [root, ...descendants];
  const oldIds = new Set<string>();
  const requiredIds = new Set<string>();
  const review = weeklyReview(root);
  if (review) requiredIds.add(review.id);
  for (const row of tree) {
    const problem = identities.issue(row);
    if (problem) throw new Error(problem);
    const id = oneValue(row, 'id');
    if (id) oldIds.add(id);
    if (row !== root && metadataValues(row, 'rec').length) {
      throw new Error('Resolve independent recurrence on a subtask before repeating its parent.');
    }
    for (const link of [...metadataValues(row, 'parent'), ...dependencyIds(row)]) requiredIds.add(link);
  }
  const newIds = new Map<string, string>();
  const generated = new Set<string>();
  for (const id of requiredIds) {
    if (!oldIds.has(id)) continue;
    let replacement: string;
    replacement = newRecordId((id) => identities.has(id) || generated.has(id));
    newIds.set(id, replacement);
    generated.add(replacement);
  }

  const nextRoot = projectRoot(root, completedOn, schedule, review);
  return tree.map((row) => {
    const { creationDate, closureDate, status } = row.record;
    const archival = status !== 'open';
    const priority = archival ? oneValue(row, 'pri') : row.record.priority;
    if (priority && !/^[A-Z]$/u.test(priority)) throw new Error('Resolve the invalid archived priority first.');
    const prefix = archival ? ['x', closureDate, creationDate] : [priority && `(${priority})`, creationDate];
    const dates = row === root ? nextRoot.dates : projectChild(row, nextRoot.shift);

    const added = new Set<string>();
    const body = rewriteTokens(stripPrefix(row.raw, prefix), (token) => {
      const metadata = metadataToken(token);
      if (!metadata) return token;
      const { key, value } = metadata;
      if (archiveFields.has(key)) return null;
      if (review && key === weeklyReviewRun) return null;
      if (key === 'id') {
        const id = newIds.get(value);
        return id ? `id:${id}` : null;
      }
      if (key === 'parent') return `parent:${newIds.get(value) ?? value}`;
      if (key === 'after') return `after:${value.split(',').map((id) => newIds.get(id) ?? id).join(',')}`;
      if (key === 't' || key === 'due') {
        added.add(key);
        return dates[key] ? `${key}:${dates[key]}` : null;
      }
      return token;
    });
    const newDates = (['t', 'due'] as const).flatMap((key) => dates[key] && !added.has(key) ? [`${key}:${dates[key]}`] : []);
    return [...(priority ? [`(${priority})`] : []), completedOn, body.trim(), ...newDates].join(' ');
  });
}

export function unchangedSuccessor(records: readonly LocatedRecord[], proof: OccurrenceProof): LocatedRecord[] | undefined {
  if (!proof.next.length) return;
  const archived = records.filter((row) => row.file === 'done.txt' && row.raw === proof.archived);
  if (archived.length !== 1) return;
  const expected = new Map<string, number>();
  for (const raw of proof.next) expected.set(raw, (expected.get(raw) ?? 0) + 1);
  const candidates = records.filter((row) => row.file === 'todo.txt' && row.record.status === 'open' && expected.has(row.raw));
  if (candidates.length !== proof.next.length) return;
  for (const row of candidates) expected.set(row.raw, expected.get(row.raw)! - 1);
  if ([...expected.values()].some((remaining) => remaining !== 0)) return;

  const identities = indexIdentities(records);
  const claimed = new Set(candidates.map(recordKey));
  const ids = new Set(candidates.flatMap((row) => metadataValues(row, 'id')));
  if (candidates.some((row) => identities.issue(row))) return;
  if (records.some((row) => !claimed.has(recordKey(row)) &&
    [...dependencyIds(row), ...metadataValues(row, 'parent')].some((id) => ids.has(id)))) return;
  return candidates;
}
