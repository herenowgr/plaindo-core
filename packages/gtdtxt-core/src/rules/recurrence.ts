// SPDX-License-Identifier: BSD-3-Clause
import { isCalendarDate } from '../models/collection.ts';

type Unit = 'd' | 'w' | 'm' | 'y';
export type Recurrence = { interval: number; unit: Unit; scheduled: boolean };
type Dates = { t?: string; due?: string };

export class RecurrenceDateRangeError extends Error {
  constructor() {
    super('The next recurrence falls outside the supported date range.');
  }
}

export function parseRecurrence(value: string): Recurrence | undefined {
  const match = /^(\+?)([1-9]\d*)([dwmy])$/u.exec(value);
  if (!match) return;
  const interval = Number(match[2]);
  if (Number.isSafeInteger(interval)) return { interval, unit: match[3] as Unit, scheduled: match[1] === '+' };
}

function calendar(value: string): Date {
  if (!isCalendarDate(value)) throw new Error('Resolve the invalid recurrence date first.');
  return new Date(`${value}T00:00:00.000Z`);
}

function format(date: Date): string {
  if (Number.isFinite(date.getTime()) && date.getUTCFullYear() >= 1 && date.getUTCFullYear() <= 9999) {
    return date.toISOString().slice(0, 10);
  }
  throw new RecurrenceDateRangeError();
}

export function shiftCalendarDays(value: string, days: number): string {
  const date = calendar(value);
  date.setUTCDate(date.getUTCDate() + days);
  return format(date);
}

function addInterval(value: string, recurrence: Recurrence): string {
  const { interval, unit } = recurrence;
  if (unit === 'd' || unit === 'w') return shiftCalendarDays(value, interval * (unit === 'w' ? 7 : 1));
  const result = calendar(value);
  const day = result.getUTCDate();
  result.setUTCDate(1);
  if (unit === 'm') result.setUTCMonth(result.getUTCMonth() + interval);
  else result.setUTCFullYear(result.getUTCFullYear() + interval);
  const monthEnd = new Date(result);
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
  result.setUTCDate(Math.min(day, monthEnd.getUTCDate()));
  return format(result);
}

function daysBetween(first: string, last: string): number {
  return (calendar(last).getTime() - calendar(first).getTime()) / 86_400_000;
}

export function nextOccurrenceDates(dates: Dates, completedOn: string, recurrence: Recurrence) {
  const scheduledDate = dates.due ?? dates.t;
  if (recurrence.scheduled && !scheduledDate) throw new Error('Scheduled repetition requires a start or due date.');
  const anchor = addInterval(recurrence.scheduled ? scheduledDate! : completedOn, recurrence);
  const nextDates: Dates = dates.due
    ? { due: anchor, t: dates.t ? shiftCalendarDays(anchor, daysBetween(dates.due, dates.t)) : undefined }
    : { t: anchor };
  return { dates: nextDates, shift: daysBetween(scheduledDate ?? completedOn, anchor) };
}
