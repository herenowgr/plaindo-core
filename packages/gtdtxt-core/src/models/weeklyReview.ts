// SPDX-License-Identifier: MIT
import { isCalendarDate } from './collection.ts';
import type { LocatedRecord } from './collection.ts';
import { attachmentPath } from './attachments.ts';
import { isChecklistPath, isTemplatePath } from './checklists.ts';
import { metadataValues, validRecordId } from '../rules/relationships.ts';
import { shiftCalendarDays } from '../rules/recurrence.ts';

export const weeklyReviewField = 'plaindo-weekly';
export const weeklyReviewRun = 'plaindo-weekly-run';
export const weeklyReviewDays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

export function weeklyReview(row: LocatedRecord) {
  const [mode] = metadataValues(row, weeklyReviewField);
  const [id] = metadataValues(row, 'id');
  const [date] = metadataValues(row, 't');
  const [link] = metadataValues(row, 'file');
  const path = link && attachmentPath(link);
  if (row.file !== 'todo.txt' || row.record.status !== 'open' || !id ||
      !(validRecordId(id) || /^[a-z0-9]{6}$/u.test(id)) ||
      (mode !== 'reset' && mode !== 'keep') || !date || !isCalendarDate(date) || !path ||
      !isChecklistPath(path) || isTemplatePath(path) || metadataValues(row, 'rec')[0] !== '+1w') return;
  const [run] = metadataValues(row, weeklyReviewRun);
  return { id, date, path, run: run && /^[a-f0-9]{32}$/u.test(run) ? run : id,
    day: new Date(date + 'T00:00:00Z').getUTCDay(), reset: mode === 'reset' };
}

export function weeklyReviewDate(today: string, day: number, strictlyFuture = false) {
  const offset = (day - new Date(today + 'T00:00:00Z').getUTCDay() + 7) % 7;
  return shiftCalendarDays(today, offset || (strictlyFuture ? 7 : 0));
}
