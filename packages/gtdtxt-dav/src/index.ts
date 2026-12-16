// SPDX-License-Identifier: BSD-3-Clause
import { isCalendarDate, readRecords, energyLevels, dependencyIds, indexIdentities, metadataValues, parseDocument, parseRecord } from '@plaindo/gtdtxt-core';
import type { Collection, CollectionFile, LocatedRecord } from '@plaindo/gtdtxt-core';
import { emptyEventDraft } from '@plaindo/dav-core/calendar';
import type { CalendarOccurrence, EventDraft, EventResource } from '@plaindo/dav-core/calendar';
import { changeCalendarEvent, createCalendarEvent, matchesOpenXchangeWrite, readCalendarEvent, sameCalendarData } from '@plaindo/dav-core/events';
import type { EventTransport } from '@plaindo/dav-core/events';

export type TransferRecord = { file: CollectionFile; raw: string };
export type TransferEvent = Pick<EventResource, 'calendar' | 'url' | 'data'>;

export const transferListDestinations: readonly Exclude<CollectionFile, 'done.txt'>[] = ['inbox.txt', 'todo.txt', 'somedaymaybe.txt', 'reference.txt'];
const portableFields = new Set(['id', 'due', 't', 'url']);
const taskFieldLabels = new Map([
  ['est', 'Estimate (minutes)'], ['pri', 'Priority'], ['who', 'Waiting for'], ['t', 'Start date'], ['due', 'Due date'],
]);

export function calendarFieldLoss({ record }: LocatedRecord): string[] {
  return [
    ...record.projects.map((value) => `Project · +${value}`),
    ...record.contexts.map((value) => {
      const energy = energyLevels.find(({ context }) => context === value);
      return energy ? `Energy required · ${energy.label}` : `Context · @${value}`;
    }),
    ...(record.priority ? [`Priority · ${record.priority}`] : []),
    ...record.metadata.flatMap(({ key, value }) => {
      const label = taskFieldLabels.get(key);
      return label ? [`${label} · ${value}`] : [];
    }),
  ];
}

export function transferableRecord(collection: Collection, source: TransferRecord, omitTaskFields = false): LocatedRecord {
  const records = readRecords(collection);
  const matches = records.filter(({ file, raw }) => file === source.file && raw === source.raw);
  const item = matches[0];
  if (matches.length !== 1 || item.record.status !== 'open') throw new Error('The original list record changed or is ambiguous.');
  const record = item.record;
  const ids = metadataValues(item, 'id');
  if (item.file === 'projects.txt' || item.file === 'done.txt' || item.file === 'ticklers.txt' || !omitTaskFields && record.projects.length ||
    record.metadata.some(({ key }) => key === 'parent' || key === 'after') || indexIdentities(records).issue(item) ||
    records.some((row) => ids.some((id) => dependencyIds(row).includes(id) || metadataValues(row, 'parent').includes(id)))) {
    throw new Error('Resolve the item’s list relationships or move it to a regular list before moving it to Calendar.');
  }
  const dates = record.metadata.filter(({ key }) => key === 'due' || key === 't');
  const urls = metadataValues(item, 'url');
  if ((!omitTaskFields && (record.contexts.length || record.priority)) ||
    record.metadata.some(({ key }) => !portableFields.has(key) && !(omitTaskFields && taskFieldLabels.has(key))) ||
    dates.length > 1 || dates.some(({ value }) => !isCalendarDate(value)) || urls.length > 1 ||
    urls.some((url) => !/^https?:\/\//iu.test(url))) {
    throw new Error('Remove list-only fields, attachments or extra dates and links before moving this item to Calendar.');
  }
  return item;
}

export function eventDraftForRecord(item: LocatedRecord, date: string, calendar: string): EventDraft {
  const eventDate = metadataValues(item, 'due')[0] ?? metadataValues(item, 't')[0] ?? date;
  return { ...emptyEventDraft(eventDate, calendar), title: item.record.description, url: metadataValues(item, 'url')[0] ?? '' };
}

export function listDraftForEvent(event: CalendarOccurrence, { includeSchedule = true } = {}) {
  const { location, notes, url } = event.draft;
  const { date: start, endDate, start: from, end: to, zone } = event.draft;
  const range = start === endDate ? start : `${start} through ${endDate}`;
  const date = event.allDay ? range : `${range} ${from.replace(':', 'h')}–${to.replace(':', 'h')} (${zone})`;
  // Keep description text that resembles GTD tags or metadata in the description field.
  return [event.title, includeSchedule ? date : '', location, notes, url].filter(Boolean).join(' · ').trim().split(/\s+/u).map((token) => {
    if (/^[@+]\S/u.test(token)) return `${token[0]} ${token.slice(1).replace(/:/gu, ': ')}`;
    return /:\/\//u.test(token) ? token : token.replace(/:(?=\S)/gu, ': ');
  }).join(' ');
}

export function matchingRecord(text: string, transfer: { record: TransferRecord }) {
  const matches = parseDocument(text).lines.filter(({ raw }) => raw === transfer.record.raw);
  if (matches.length > 1) throw new Error('The transfer record is ambiguous in its list.');
  return matches.length === 1;
}

export function checkRemovedRecord(text: string, transfer: { record: TransferRecord }) {
  if (matchingRecord(text, transfer)) throw new Error('The original record is still on WebDAV. Review its sync status.');
  const id = parseRecord(transfer.record.raw)?.metadata.find(({ key }) => key === 'id')?.value;
  if (id && parseDocument(text).lines.some(({ record }) => record?.metadata.some(({ key, value }) => key === 'id' && value === id))) {
    throw new Error('The original record changed on WebDAV. It has been preserved.');
  }
}

export function matchesTransferDestination(remote: EventResource, target: TransferEvent,
  matchesWrite = matchesOpenXchangeWrite) {
  return sameCalendarData(remote.data, target.data) || matchesWrite(remote.data, target.data);
}

/** Retry by reading the same resource. An interrupted create keeps its original operation ID. */
export async function confirmCalendarDestination(transport: EventTransport, event: TransferEvent, id: string,
  current: EventResource | null, matchesWrite = matchesOpenXchangeWrite) {
  const { calendar, url, data } = event;
  if (!current) {
    await createCalendarEvent(transport, calendar, id, data, matchesWrite);
    current = await readCalendarEvent(transport, calendar, url);
  }
  if (!current || !matchesTransferDestination(current, event, matchesWrite)) {
    throw new Error('The destination calendar did not confirm the intended event.');
  }
  return current;
}

/** Call after confirming the destination record. A changed source is left in place. */
export async function removeVerifiedCalendarSource(transport: EventTransport, event: TransferEvent, tag: string,
  current: EventResource | null) {
  if (!current) return;
  if (current.etag !== tag || !sameCalendarData(current.data, event.data)) {
    throw new Error('The original calendar event changed. It has been preserved.');
  }
  await changeCalendarEvent(transport, current, null);
  if (await readCalendarEvent(transport, event.calendar, event.url)) {
    throw new Error('Calendar has not confirmed that the original event was removed.');
  }
}
