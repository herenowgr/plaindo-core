// SPDX-License-Identifier: BSD-3-Clause
import { calendarCollectionKey, canWriteCalendar } from './calendars.ts';
import type { CalendarAccount } from './calendars.ts';
import { androidReminderMethodProperty, parseCalendar } from './calendarEvents.ts';
import type { CalendarOccurrence, EventResource } from './calendarEvents.ts';
import { isStrongEtag } from './etag.ts';
import { changeCalendarEvent, matchesOpenXchangeWrite, readCalendarEvent, sameCalendarData, writeCalendarEvent } from './events.ts';
import type { EventTransport } from './events.ts';
import type { CalendarCache, CalendarWritePolicy } from './offline.ts';

type MoveAccount = Pick<CalendarAccount, 'endpoint' | 'username'>;
export type CalendarMove = {
  id: string;
  title: string;
  source: EventResource;
  origin: MoveAccount;
  destination: EventResource;
  target: MoveAccount;
  targetTag?: string;
};

export function canMoveCalendarEvent(event: CalendarOccurrence) {
  const { source } = event;
  if (!event.writable || event.recurring || source.pending || source.transferring || source.restrictTransfer || !isStrongEtag(source.etag)) return false;
  const root = parseCalendar(source.data);
  const entries = root.getAllSubcomponents('vevent');
  return entries.length === 1 && !root.hasProperty('method') && !entries[0].hasProperty('organizer') &&
    !entries[0].hasProperty('attendee') && !entries[0].hasProperty('recurrence-id') &&
    !entries[0].getAllSubcomponents('valarm').some((alarm) => alarm.hasProperty(androidReminderMethodProperty));
}

type MoveSide = { account: CalendarAccount; transport: EventTransport; readCache: () => Promise<CalendarCache> };

export async function syncCalendarMove(move: CalendarMove, origin: MoveSide, target: MoveSide,
  rememberTarget: (etag: string) => Promise<void>, writePolicy?: CalendarWritePolicy) {
  const { source, destination, targetTag } = move;
  const writable = (side: MoveSide, ref: EventResource) => side.account.calendars.find(({ url }) =>
    calendarCollectionKey(url) === calendarCollectionKey(ref.calendar));
  const sourceCalendar = writable(origin, source);
  const targetCalendar = writable(target, destination);
  if (!sourceCalendar || !targetCalendar || !canWriteCalendar(sourceCalendar) || !canWriteCalendar(targetCalendar)) {
    throw new Error('Both calendars must be writable to finish this move.');
  }
  const hasChanges = async (side: MoveSide, ref: EventResource) =>
    (await side.readCache()).changes.some(({ url }) => url === ref.url);
  if (await hasChanges(origin, source) || await hasChanges(target, destination)) {
    throw new Error('Sync pending edits to this event before continuing the move.');
  }
  const readSource = () => readCalendarEvent(origin.transport, sourceCalendar.url, source.url);
  const readTarget = () => readCalendarEvent(target.transport, targetCalendar.url, destination.url);
  const original = await readSource();
  if (original ? original.etag !== source.etag || !isStrongEtag(source.etag) || !sameCalendarData(original.data, source.data) : !targetTag) {
    throw new Error('The original event changed or is unavailable. The move has paused.');
  }
  let saved = await readTarget();
  if (!saved && !targetTag) {
    await writeCalendarEvent(target.transport, targetCalendar.url, destination.url, null, destination.data);
    saved = await readTarget();
  }
  const matches = saved && (sameCalendarData(saved.data, destination.data) ||
    (writePolicy?.(destination.calendar)?.matchesWrite ?? matchesOpenXchangeWrite)(saved.data, destination.data));
  if (!matches || !saved?.etag || targetTag && saved.etag !== targetTag) {
    throw new Error('The destination did not confirm the event or has changed. The move has paused.');
  }
  if (!targetTag) {
    await rememberTarget(saved.etag);
    if ((await readTarget())?.etag !== saved.etag) throw new Error('The destination event changed. The original has been kept.');
  }
  if (original) {
    await changeCalendarEvent(origin.transport, original, null);
    if (await readSource()) throw new Error('The original calendar has not confirmed removal.');
  }
  return saved;
}
