// SPDX-License-Identifier: MIT
import { isCalendarDate } from '../models/collection.ts';
import { weeklyReview, weeklyReviewDate, weeklyReviewRun } from '../models/weeklyReview.ts';
import type { LocatedRecord } from '../models/collection.ts';
import { dependencyIds, indexIdentities, metadataValues, newRecordId, recordKey } from '../rules/relationships.ts';
import { nextOccurrenceDates, parseRecurrence, RecurrenceDateRangeError } from '../rules/recurrence.ts';
import type { Recurrence } from '../rules/recurrence.ts';
import { isProjectToken, metadataToken } from '../parser/tokens.ts';
import { archiveFields, recordBody, rewriteTokens } from '../serializer/recordText.ts';

export type OccurrenceProof = { archived: string; next: string[] };
export type RecurrenceChoice = { rule?: string | null; project?: string | null };

// Single-value fields use their first occurrence; later copies stay in the line.
function oneValue(row: LocatedRecord, key: string): string | undefined {
  return metadataValues(row, key)[0];
}

/**
 * Why completing this record will not create a next occurrence, if it has a
 * `rec:` that cannot repeat yet, or requires a choice before completion.
 */
export function recurrenceIssue(row: LocatedRecord, completedOn?: string): string | undefined {
  return recurrenceProblem(row, completedOn)?.message;
}

/** A short label for the list row, and the full explanation for the completion panel. */
export function recurrenceProblem(row: LocatedRecord, completedOn?: string, selected?: string):
  { label: string; message: string } | undefined {
  const rules = metadataValues(row, 'rec');
  const value = selected ?? rules[0];
  if (value === undefined) return;
  if (row.file !== 'todo.txt') {
    return { label: 'Only actions repeat', message: 'A repeat in this list does not create a next occurrence.' };
  }
  if (selected === undefined && rules.length > 1) {
    return { label: 'More than one repeat', message: 'Choose which repeat to use or complete without repeating.' };
  }
  const schedule = parseRecurrence(value);
  if (!schedule) {
    return { label: `Repeat rec:${value} not supported`,
      message: `The repeat interval rec:${value} is not supported. No next occurrence will be created.` };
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
      projectRoot(row, completedOn, schedule, weeklyReview(row));
    } catch (error) {
      if (error instanceof RecurrenceDateRangeError) {
        return { label: 'Repeat date out of range',
          message: 'The next repeat date is outside the supported range. No next occurrence will be created.' };
      }
      throw error;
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

export function repeatAction(
  row: LocatedRecord,
  records: readonly LocatedRecord[],
  completedOn: string,
  choice?: RecurrenceChoice,
): string | undefined {
  const rules = metadataValues(row, 'rec');
  if (row.file !== 'todo.txt' || !rules.length || choice?.rule === null) return;
  if (rules.length > 1 && choice?.rule === undefined) {
    throw new Error('Choose which repeat to use or complete without repeating.');
  }
  const rule = choice?.rule ?? rules[0];
  if (!rules.includes(rule)) throw new Error('Choose one of the recorded repeat values.');
  const schedule = parseRecurrence(rule);
  if (!schedule || recurrenceProblem(row, completedOn, rule)) return;
  const projects = row.record.projects;
  if (projects.length > 1 && choice?.project === undefined) {
    throw new Error('Choose a project for the next action or repeat it without a project.');
  }
  const project = choice?.project === null ? undefined : choice?.project ?? projects[0];
  if (project && !projects.includes(project)) throw new Error('Choose one of the recorded projects.');
  const review = weeklyReview(row);
  const identities = indexIdentities(records);
  const problem = identities.issue(row);
  if (problem) throw new Error(problem);
  const id = review && newRecordId(identities.isReserved);
  const { dates } = projectRoot(row, completedOn, schedule, review);
  const { priority } = row.record;
  const written = new Set<string>();
  const body = rewriteTokens(recordBody(row.raw, row.record), (token) => {
    if (isProjectToken(token)) {
      if (written.has('project') || !project) return null;
      written.add('project');
      return `+${project}`;
    }
    const metadata = metadataToken(token);
    if (!metadata) return token;
    const { key } = metadata;
    if (archiveFields.has(key) || (review && key === weeklyReviewRun)) return null;
    if (key === 'id') return id ? `id:${id}` : null;
    if (key === 'rec' || key === 't' || key === 'due') {
      if (written.has(key)) return null;
      written.add(key);
      if (key === 'rec') return `rec:${rule}`;
      return dates[key] ? `${key}:${dates[key]}` : null;
    }
    return token;
  });
  const newDates = (['t', 'due'] as const).flatMap((key) => dates[key] && !written.has(key) ? [`${key}:${dates[key]}`] : []);
  return [priority && `(${priority})`, completedOn, body.trim(), ...newDates].filter(Boolean).join(' ');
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
