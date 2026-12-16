// SPDX-License-Identifier: BSD-3-Clause
import ICAL from 'ical.js';
import { tzlib_get_ical_block } from 'timezones-ical-library';
import { isCalendarDate, localDate } from './dates.ts';

type Component = InstanceType<typeof ICAL.Component>;
type Time = InstanceType<typeof ICAL.Time>;
type IcalEvent = InstanceType<typeof ICAL.Event>;

export type EventResource = {
  calendar: string; url: string; data: string; etag?: string; pending?: boolean; conflicted?: boolean;
  transferring?: boolean; restrictTransfer?: boolean;
};

export type EventDraft = {
  title: string; calendar: string; date: string; endDate: string; allDay: boolean;
  start: string; end: string; zone: string; location: string; notes: string; url: string;
  repeat: string; alarm: string;
};
export type CalendarOccurrence = {
  key: string; source: EventResource; uid: string; title: string; date: string; lastDate: string;
  time: string; endTime: string; endDate: string; allDay: boolean; recurring: boolean; writable: boolean;
  editRestriction?: 'schedule' | 'version' | 'structure' | 'zone';
  recurrence?: Time;
  reminderAt?: number;
  floatingReminder?: { start: string; minutes: number };
  reminders: { at: number; minutes: number; localStart?: string }[];
  draft: EventDraft;
  series: EventDraft;
};

export const deviceTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export function offsetDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function localMidnight(date: string) {
  return new Date(`${date}T00:00:00`);
}

export function emptyEventDraft(date: string, calendar: string): EventDraft {
  return { title: '', calendar, date, endDate: date, allDay: false, start: '09:00', end: '10:00', zone: deviceTimeZone(),
    location: '', notes: '', url: '', repeat: '', alarm: '' };
}

// Windows time zone names that Outlook and Exchange write without a VTIMEZONE (BF-49).
const windowsZones: Record<string, string> = {
  'GTB Standard Time': 'Europe/Athens', 'W. Europe Standard Time': 'Europe/Berlin', 'Romance Standard Time': 'Europe/Paris',
  'Central Europe Standard Time': 'Europe/Budapest', 'Central European Standard Time': 'Europe/Warsaw',
  'GMT Standard Time': 'Europe/London', 'Greenwich Standard Time': 'Atlantic/Reykjavik', 'FLE Standard Time': 'Europe/Helsinki',
  'E. Europe Standard Time': 'Europe/Chisinau', 'Turkey Standard Time': 'Europe/Istanbul', 'Russian Standard Time': 'Europe/Moscow',
  'Israel Standard Time': 'Asia/Jerusalem', 'Arabian Standard Time': 'Asia/Dubai', 'India Standard Time': 'Asia/Kolkata',
  'China Standard Time': 'Asia/Shanghai', 'Tokyo Standard Time': 'Asia/Tokyo', 'AUS Eastern Standard Time': 'Australia/Sydney',
  'Eastern Standard Time': 'America/New_York', 'Central Standard Time': 'America/Chicago', 'Mountain Standard Time': 'America/Denver',
  'Pacific Standard Time': 'America/Los_Angeles', 'Atlantic Standard Time': 'America/Halifax', 'E. South America Standard Time': 'America/Sao_Paulo',
  'Cyprus Standard Time': 'Asia/Nicosia', 'Coordinated Universal Time': 'UTC',
};

/** Calendars with a TZID that matches no known zone: their times show as written, and the events are read-only. */
const unknownZones = new WeakSet<Component>();

function zoneBlock(id: string) {
  const mozilla = /^\/[^/]+\/[^/]+\/(.+)$/u.exec(id)?.[1];
  for (const name of [id, windowsZones[id], mozilla]) {
    const block = name && tzlib_get_ical_block(name)?.[0];
    if (block) return block;
  }
}

export function zoneById(root: Component, id: string, lenient = false) {
  if (id === 'UTC' || id === 'Etc/UTC' || id === 'GMT' || windowsZones[id] === 'UTC') return ICAL.Timezone.utcTimezone;
  if (id === 'floating') return ICAL.Timezone.localTimezone;
  const existing = root.getTimeZoneByID(id);
  if (existing) return existing;
  const block = zoneBlock(id);
  if (!block) {
    if (!lenient) throw new Error(`Unknown event time zone: ${id}`);
    unknownZones.add(root);
    return;
  }
  const component = new ICAL.Component(ICAL.parse(block));
  if (component.name !== 'vtimezone') throw new Error(`Unknown event time zone: ${id}`);
  if (component.getFirstPropertyValue('tzid') !== id) component.updatePropertyWithValue('tzid', id);
  root.addSubcomponent(component);
  return new ICAL.Timezone({ component, tzid: id });
}

export function parseCalendar(data: string) {
  const root = new ICAL.Component(ICAL.parse(data));
  if (root.name !== 'vcalendar') throw new Error('The server returned an invalid calendar event.');
  for (const component of root.getAllSubcomponents('vevent')) {
    for (const property of component.getAllProperties()) {
      const zone = property.getParameter('tzid');
      if (typeof zone === 'string') zoneById(root, zone, true);
    }
  }
  return root;
}

function isFloating(time: Time) {
  return time.zone === ICAL.Timezone.localTimezone;
}

function identity(time: Time) {
  return time.isDate || isFloating(time) ? time.toString() : time.convertToZone(ICAL.Timezone.utcTimezone).toString();
}

function displayed(time: Time) {
  const literal = time.toString();
  if (time.isDate || isFloating(time)) return { date: literal.slice(0, 10), time: literal.slice(11, 16) };
  const instant = time.toJSDate();
  const hours = String(instant.getHours()).padStart(2, '0');
  const minutes = String(instant.getMinutes()).padStart(2, '0');
  return { date: localDate(instant), time: hours + ':' + minutes };
}

function endDay(start: Time, end: Time, inDeviceZone: boolean) {
  const date = inDeviceZone ? displayed(end) : { date: end.toString().slice(0, 10), time: end.toString().slice(11, 16) };
  const first = inDeviceZone ? displayed(start).date : start.toString().slice(0, 10);
  return date.date > first && (start.isDate || date.time === '00:00') ? offsetDays(date.date, -1) : date.date;
}

function text(component: Component, name: string) {
  const value = component.getFirstPropertyValue(name);
  return typeof value === 'string' ? value : '';
}

const wallClocks = new Map<string, Intl.DateTimeFormat>();
export function calendarWallTime(instant: Date, zone: string) {
  let clock = wallClocks.get(zone);
  if (!clock) {
    clock = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    wallClocks.set(zone, clock);
  }
  const parts = Object.fromEntries(clock.formatToParts(instant).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

export const maximumCalendarReminderMinutes = 2_147_483_647;
export const androidReminderMethodProperty = 'x-plaindo-android-reminder-method';

export function calendarReminderEntries(value: string) {
  if (!value || value === 'existing') return [];
  const entries = [...new Set(value.split(','))].map((item) => {
    const match = /^(email:)?(\d+)$/u.exec(item);
    return { minutes: match ? Number(match[2]) : NaN, email: !!match?.[1] };
  });
  if (value.split(',').length > 3 || entries.some(({ minutes }) => !Number.isSafeInteger(minutes) || minutes > maximumCalendarReminderMinutes)) {
    throw new Error('Choose a valid reminder.');
  }
  return entries;
}

export function calendarReminderMinutes(value: string) {
  return [...new Set(calendarReminderEntries(value).map(({ minutes }) => minutes))];
}

function alarmMinutes(alarm: Component, includeEmail = false) {
  if (!includeEmail && text(alarm, androidReminderMethodProperty) === 'EMAIL') return;
  const trigger = alarm.getFirstPropertyValue('trigger');
  const seconds = trigger instanceof ICAL.Duration ? trigger.toSeconds() : NaN;
  const related = alarm.getFirstProperty('trigger')?.getParameter('related');
  return text(alarm, 'action') === 'DISPLAY' && !alarm.hasProperty('repeat') && (!related || related === 'START') &&
    Number.isSafeInteger(seconds) && seconds <= 0 && seconds % 60 === 0 ? Math.abs(seconds) / 60 : undefined;
}

function alarmValue(component: Component) {
  const alarms = component.getAllSubcomponents('valarm');
  const minutes = alarms.map((alarm) => alarmMinutes(alarm, true));
  return minutes.length <= 3 && minutes.every((value) => value !== undefined && value <= maximumCalendarReminderMinutes)
    ? minutes.map((value, index) => text(alarms[index], androidReminderMethodProperty) === 'EMAIL' ? `email:${value}` : value).join(',')
    : 'existing';
}

function draftFrom(event: InstanceType<typeof ICAL.Event>, start: Time, end: Time, calendar: string): EventDraft {
  const startZone = event.component.getFirstProperty('dtstart')?.getParameter('x-plaindo-zone');
  const endZone = event.component.getFirstProperty('dtend')?.getParameter('x-plaindo-zone');
  const startText = typeof startZone === 'string' ? calendarWallTime(start.toJSDate(), startZone) : start.toString();
  const endText = typeof startZone === 'string' ? calendarWallTime(end.toJSDate(), typeof endZone === 'string' ? endZone : startZone) : end.toString();
  const date = startText.slice(0, 10);
  const repeat = event.component.getFirstPropertyValue('rrule');
  return { title: event.summary ?? '', calendar, date, endDate: start.isDate ? endDay(start, end, false) : endText.slice(0, 10),
    allDay: start.isDate, start: startText.slice(11, 16) || '09:00', end: endText.slice(11, 16) || '10:00',
    zone: start.isDate ? deviceTimeZone() : typeof startZone === 'string' ? startZone : isFloating(start) ? 'floating' : start.zone.tzid,
    location: event.location ?? '', notes: event.description ?? '', url: text(event.component, 'url'),
    repeat: repeat instanceof ICAL.Recur ? repeat.toString() : '', alarm: alarmValue(event.component),
  };
}

function exactProviderTime(event: IcalEvent, name: 'dtstart' | 'dtend', occurrence: Time) {
  const property = event.component.getFirstProperty(name);
  const ownTime = property?.getFirstValue();
  const exact = property?.getParameter('x-plaindo-instant');
  if (typeof exact !== 'string' || !(ownTime instanceof ICAL.Time) || ownTime.toString() !== occurrence.toString()) return occurrence;
  const instant = new Date(exact);
  return Number.isFinite(instant.getTime()) ? ICAL.Time.fromJSDate(instant, true) : occurrence;
}

function includesScheduling(root: Component): boolean {
  return root.hasProperty('attendee') || root.hasProperty('method') ||
    root.getAllSubcomponents('vevent').some((component) => component.hasProperty('attendee') ||
      !!component.getFirstProperty('recurrence-id')?.getParameter('range'));
}

const supportedTransferFields = new Set([
  'uid', 'summary', 'description', 'location', 'url', 'dtstart', 'dtend', 'duration', 'dtstamp', 'created', 'last-modified', 'sequence',
]);

export function isTransferableCalendarEvent(event: CalendarOccurrence) {
  if (!event.writable || !event.source.etag || event.source.pending || event.source.transferring || event.source.restrictTransfer ||
    event.recurring || event.draft.alarm) return false;
  const root = parseCalendar(event.source.data);
  const entries = root.getAllSubcomponents('vevent');
  if (entries.length !== 1 || entries[0].getAllSubcomponents().length) return false;
  const properties = entries[0].getAllProperties();
  return properties.every(({ name }) => supportedTransferFields.has(name)) &&
    new Set(properties.map(({ name }) => name)).size === properties.length;
}

function calendarEntries(source: EventResource) {
  const root = parseCalendar(source.data);
  const entries = root.getAllSubcomponents('vevent');
  const masters = new Map<string, IcalEvent>();
  const exceptions: IcalEvent[] = [];
  const cancelledSeries = new Set<string>();
  for (const component of entries) {
    const event = new ICAL.Event(component, { exceptions: [] });
    if (!event.uid) continue;
    if (text(component, 'status') === 'CANCELLED') {
      if (!event.recurrenceId) cancelledSeries.add(event.uid);
      else if (!event.startDate) {
        // Give the recurrence engine an in-memory anchor for this cancellation.
        // Leave the original iCalendar data untouched.
        const cancellation = new ICAL.Component(JSON.parse(JSON.stringify(component.toJSON())));
        timeProperty(cancellation, 'dtstart', event.recurrenceId);
        exceptions.push(new ICAL.Event(cancellation));
        continue;
      }
    }
    if (!event.startDate) continue;
    if (event.recurrenceId) exceptions.push(event);
    else masters.set(event.uid, event);
  }
  for (const uid of cancelledSeries) masters.delete(uid);
  const activeExceptions = exceptions.filter(({ uid }) => !cancelledSeries.has(uid));
  for (const exception of activeExceptions) masters.get(exception.uid)?.relateException(exception);
  const editRestriction: CalendarOccurrence['editRestriction'] = unknownZones.has(root) ? 'zone' : includesScheduling(root) ? 'schedule'
    : root.hasProperty('x-plaindo-android-readonly') ? 'structure'
    : !source.etag && !source.pending ? 'version'
    : masters.size !== 1 || new Set(entries.map((entry) => text(entry, 'uid'))).size !== 1 ? 'structure' : undefined;
  return { masters, exceptions: activeExceptions, editRestriction };
}

function occurrenceCollector(source: EventResource, restriction: CalendarOccurrence['editRestriction'], range?: { from: string; to: string }) {
  const result = new Map<string, CalendarOccurrence>();
  function add(event: IcalEvent, start: Time, end: Time, master: IcalEvent | undefined, recurrence?: Time) {
    if (text(event.component, 'status') === 'CANCELLED' || (master && text(master.component, 'status') === 'CANCELLED')) return;
    const actualStart = exactProviderTime(event, 'dtstart', start);
    let actualEnd = exactProviderTime(event, 'dtend', end);
    const duration = event.component.getFirstPropertyValue('duration');
    if (actualStart !== start && !event.component.hasProperty('dtend') && duration instanceof ICAL.Duration) {
      actualEnd = actualStart.clone();
      actualEnd.addDuration(duration);
    }
    const shown = displayed(actualStart);
    const shownEnd = displayed(actualEnd);
    const lastDate = endDay(actualStart, actualEnd, true);
    if (range && (lastDate < range.from || shown.date >= range.to)) return;
    const key = `${source.url}\n${event.uid}\n${recurrence ? identity(recurrence) : ''}`;
    const draft = draftFrom(event, start, end, source.calendar);
    const offsets = [...new Set(event.component.getAllSubcomponents('valarm').map((alarm) => alarmMinutes(alarm))
      .filter((minutes): minutes is number => minutes !== undefined))];
    const localStart = !start.isDate && isFloating(start) ? start.toString() : undefined;
    const reminders = offsets.map((minutes) => ({ minutes, at: actualStart.toJSDate().getTime() - minutes * 60_000, localStart }));
    const first = reminders[0];
    const editRestriction = restriction ?? (master ? undefined : 'structure');
    result.set(key, { key, source, uid: event.uid, title: event.summary || 'Untitled event', date: shown.date, lastDate,
      time: shown.time, endTime: shownEnd.time, endDate: shownEnd.date, allDay: start.isDate, recurrence, reminderAt: first?.at, reminders,
      recurring: !!recurrence || !!master?.isRecurring(), writable: !source.conflicted && !source.transferring && !editRestriction,
      ...(editRestriction && { editRestriction }),
      ...(first && localStart && { floatingReminder: { start: localStart, minutes: first.minutes } }),
      draft, series: master ? draftFrom(master, master.startDate, master.endDate, source.calendar) : draft,
    });
  }
  return { result, add };
}

export function calendarSearchEntries(source: EventResource) {
  const { masters, exceptions, editRestriction } = calendarEntries(source);
  const { result, add } = occurrenceCollector(source, editRestriction);
  for (const event of masters.values()) add(event, event.startDate, event.endDate, event);
  for (const event of exceptions) add(event, event.startDate, event.endDate, masters.get(event.uid), event.recurrenceId);
  return [...result.values()];
}

function* occurrenceWork(source: EventResource, from: string, to: string, reminderWindow = false): Generator<void, CalendarOccurrence[]> {
  const { masters, exceptions, editRestriction } = calendarEntries(source);
  if (reminderWindow) {
    let longest = -1;
    for (const event of [...masters.values(), ...exceptions]) {
      for (const alarm of event.component.getAllSubcomponents('valarm')) {
        longest = Math.max(longest, alarmMinutes(alarm) ?? -1);
      }
    }
    if (longest < 0) return [];
    to = offsetDays(to, Math.ceil(longest / 1440));
  }
  const { result, add } = occurrenceCollector(source, editRestriction, { from, to });
  const excludedBySeries = new Map<string, Set<string>>();
  for (const event of masters.values()) {
    const rules = event.component.getAllProperties('exrule').map((property) => property.getFirstValue());
    const excluded = new Set<string>();
    if (rules.length) {
      excludedBySeries.set(event.uid, excluded);
      let until = to;
      for (const exception of exceptions) {
        if (exception.uid !== event.uid || displayed(exception.startDate).date >= to) continue;
        const date = displayed(exception.recurrenceId).date;
        if (date >= until) until = offsetDays(date, 1);
      }
      for (const rule of rules) {
        if (!(rule instanceof ICAL.Recur)) continue;
        const iterator = rule.iterator(event.startDate);
        for (let count = 0, occurrence = iterator.next(); occurrence; occurrence = iterator.next(), count++) {
          if (displayed(occurrence).date >= until) break;
          if (count >= 100_000) throw new Error('A calendar exclusion rule is too large to expand for these dates.');
          excluded.add(identity(occurrence));
          if (count % 32 === 31) yield;
        }
      }
    }
    if (!event.isRecurring()) {
      if (!excluded.has(identity(event.startDate))) add(event, event.startDate, event.endDate, event);
      continue;
    }
    const iterator = event.iterator();
    for (let count = 0, occurrence = iterator.next(); occurrence; occurrence = iterator.next(), count++) {
      if (displayed(exactProviderTime(event, 'dtstart', occurrence)).date >= to) break;
      if (count >= 100_000) throw new Error('A calendar recurrence is too large to expand for these dates.');
      if (!excluded.has(identity(occurrence))) {
        const details = event.getOccurrenceDetails(occurrence);
        add(details.item, details.startDate, details.endDate, event, details.recurrenceId);
      }
      if (count % 32 === 31) yield;
    }
  }
  // An overridden occurrence can move into the range from either side of it.
  for (const event of exceptions) {
    if (!excludedBySeries.get(event.uid)?.has(identity(event.recurrenceId))) {
      add(event, event.startDate, event.endDate, masters.get(event.uid), event.recurrenceId);
    }
  }
  return [...result.values()];
}

export function calendarOccurrences(source: EventResource, from: string, to: string) {
  const work = occurrenceWork(source, from, to);
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}

function* calendarFeedWork(resources: readonly EventResource[], from: string, to: string, reminderWindow: boolean) {
  const events: CalendarOccurrence[] = [];
  let invalid = false;
  for (const resource of resources) {
    try {
      const occurrences = yield* occurrenceWork(resource, from, to, reminderWindow);
      for (const occurrence of occurrences) events.push(occurrence);
    } catch { invalid = true; }
    yield;
  }
  return { events, invalid };
}

/** Leave time for input and paint, even while expanding a long recurrence. */
export async function collectCalendarFeed(resources: readonly EventResource[], from: string, to: string, signal: AbortSignal, reminderWindow = false) {
  const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  await nextTask();
  const work = calendarFeedWork(resources, from, to, reminderWindow);
  let deadline = performance.now() + 8;
  while (!signal.aborted) {
    const step = work.next();
    if (step.done) return step.value;
    if (performance.now() >= deadline) {
      await nextTask();
      deadline = performance.now() + 8;
    }
  }
}

function localTime(root: Component, date: string, time: string, zone: string) {
  if (!isCalendarDate(date)) throw new Error('Choose a valid event date.');
  if (!time) return ICAL.Time.fromDateString(date);
  if (!/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/u.test(time)) throw new Error('Choose a valid event time.');
  const normalized = time.length === 5 ? `${time}:00` : time;
  const result = ICAL.Time.fromDateTimeString(`${date}T${normalized}`);
  result.zone = zoneById(root, zone)!;
  if (result.zone !== ICAL.Timezone.localTimezone && result.zone !== ICAL.Timezone.utcTimezone &&
    ICAL.Time.fromJSDate(result.toJSDate(), true).convertToZone(result.zone).toString().slice(0, 19) !== `${date}T${normalized}`) {
    throw new Error('That local time does not exist on this date. Choose another time.');
  }
  return result;
}

function timeProperty(component: Component, name: string, value: Time, preserveExact = false) {
  const previous = component.getFirstPropertyValue(name);
  const sameTime = preserveExact && previous instanceof ICAL.Time &&
    previous.toString() === value.toString() && previous.zone.tzid === value.zone.tzid;
  const property = component.updatePropertyWithValue(name, value);
  property.removeParameter('tzid');
  // Provider instants and zones describe the old value, including any cloned master time.
  if (!sameTime) {
    property.removeParameter('x-plaindo-instant');
    property.removeParameter('x-plaindo-zone');
  }
  if (!value.isDate && !isFloating(value) && value.zone !== ICAL.Timezone.utcTimezone) property.setParameter('tzid', value.zone.tzid);
  return property;
}

function replaceText(component: Component, name: string, value: string) {
  if (value) component.updatePropertyWithValue(name, value);
  else component.removeAllProperties(name);
}

/**
 * RFC 5545: UNTIL is a date when DTSTART is a date, local time when DTSTART is floating, and UTC otherwise.
 * After the start changes between these forms, keep the same last day (BF-43).
 */
function alignUntil(component: Component, previous?: Time) {
  const property = component.getFirstProperty('rrule');
  const rule = property?.getFirstValue();
  const start = component.getFirstPropertyValue('dtstart');
  if (!property || !(rule instanceof ICAL.Recur) || !rule.until || !(start instanceof ICAL.Time)) return;
  const until = rule.until;
  const oldZone = previous && !previous.isDate ? previous.zone : start.isDate ? ICAL.Timezone.localTimezone : start.zone;
  // The wall-clock date and time of UNTIL where the series used to happen.
  const wall = until.isDate ? until.clone()
    : isFloating(until) || until.zone === oldZone ? until.clone() : until.convertToZone(oldZone ?? ICAL.Timezone.utcTimezone);
  let next: Time;
  if (start.isDate) {
    if (until.isDate) return;
    next = ICAL.Time.fromDateString(wall.toString().slice(0, 10));
  } else if (isFloating(start)) {
    if (!until.isDate && isFloating(until)) return;
    next = ICAL.Time.fromDateTimeString(until.isDate ? `${wall.toString().slice(0, 10)}T23:59:59` : wall.toString().slice(0, 19));
  } else {
    if (!until.isDate && !isFloating(until) && until.zone === ICAL.Timezone.utcTimezone) return;
    const local = ICAL.Time.fromDateTimeString(until.isDate ? `${wall.toString().slice(0, 10)}T23:59:59` : wall.toString().slice(0, 19));
    local.zone = start.zone;
    next = local.convertToZone(ICAL.Timezone.utcTimezone);
  }
  rule.until = next;
  property.setValue(rule);
}

function updateEvent(root: Component, component: Component, draft: EventDraft, original?: EventDraft, instance?: { start: Time; end: Time } | true) {
  const title = draft.title.trim();
  if (!title) throw new Error('Enter an event title.');
  if (!isCalendarDate(draft.date) || !isCalendarDate(draft.endDate)) throw new Error('Choose valid start and end dates.');
  const previousStart = component.getFirstPropertyValue('dtstart');
  const timeFormatChanged = !original || draft.allDay !== original.allDay || draft.zone !== original.zone;
  const startChanged = timeFormatChanged || draft.date !== original?.date || draft.start !== original?.start;
  const endChanged = timeFormatChanged || draft.endDate !== original?.endDate || draft.end !== original?.end;
  const inherited = typeof instance === 'object' ? instance : undefined;
  if (startChanged || endChanged) {
    if (!draft.allDay && (!draft.start || !draft.end)) throw new Error('Choose a start and end time.');
    const event = new ICAL.Event(component);
    const replaceStart = startChanged || !!inherited;
    const replaceEnd = endChanged || !!inherited || !component.hasProperty('dtend');
    const start = startChanged ? localTime(root, draft.date, draft.allDay ? '' : draft.start, draft.zone)
      : inherited?.start ?? event.startDate;
    const end = endChanged ? localTime(root, draft.allDay ? offsetDays(draft.endDate, 1) : draft.endDate, draft.allDay ? '' : draft.end, draft.zone)
      : inherited?.end ?? event.endDate;
    const actualStart = startChanged ? start : exactProviderTime(event, 'dtstart', start);
    const actualEnd = endChanged ? end : exactProviderTime(event, 'dtend', end);
    if (actualEnd.compare(actualStart) <= 0) throw new Error('The end must be after the start.');
    if (replaceStart) timeProperty(component, 'dtstart', start, !startChanged);
    if (replaceEnd) timeProperty(component, 'dtend', end, !endChanged);
    component.removeAllProperties('duration');
  } else if (inherited) {
    timeProperty(component, 'dtstart', inherited.start, true);
    if (!component.hasProperty('duration')) timeProperty(component, 'dtend', inherited.end, true);
  }
  replaceText(component, 'summary', title);
  replaceText(component, 'description', draft.notes);
  replaceText(component, 'location', draft.location.trim());
  replaceText(component, 'url', draft.url.trim());
  if (!instance && draft.repeat !== original?.repeat) {
    component.removeAllProperties('rrule');
    if (draft.repeat) component.addPropertyWithValue('rrule', ICAL.Recur.fromString(draft.repeat));
  }
  alignUntil(component, previousStart instanceof ICAL.Time ? previousStart : undefined);
  if (draft.alarm !== original?.alarm && draft.alarm !== 'existing') {
    component.removeAllSubcomponents('valarm');
    for (const { minutes, email } of calendarReminderEntries(draft.alarm)) {
      if (email && !/^https:\/\/android-[0-9a-f-]{36}\.android-calendar\.invalid\//u.test(draft.calendar)) {
        throw new Error('Choose an Android calendar that supports email reminders.');
      }
      const alarm = new ICAL.Component('valarm');
      alarm.addPropertyWithValue('action', 'DISPLAY');
      if (email) alarm.addPropertyWithValue(androidReminderMethodProperty, 'EMAIL');
      alarm.addPropertyWithValue('description', title);
      alarm.addPropertyWithValue('trigger', ICAL.Duration.fromSeconds(-minutes * 60));
      component.addSubcomponent(alarm);
    }
  }
  component.updatePropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true));
  component.updatePropertyWithValue('sequence', (Number(component.getFirstPropertyValue('sequence')) || 0) + 1);
}

export function newCalendarEvent(draft: EventDraft, id: string) {
  const root = new ICAL.Component('vcalendar');
  root.addPropertyWithValue('version', '2.0');
  root.addPropertyWithValue('prodid', '-//PlainDo//Calendar//EN');
  const component = new ICAL.Component('vevent');
  root.addSubcomponent(component);
  component.addPropertyWithValue('uid', `${id}@plaindo.local`);
  updateEvent(root, component, draft);
  return root.toString();
}

function recurrenceProperty(component: Component, name: 'exdate' | 'rdate', time: Time) {
  const property = new ICAL.Property(name);
  property.setValue(time);
  if (!time.isDate && !isFloating(time) && time.zone !== ICAL.Timezone.utcTimezone) property.setParameter('tzid', time.zone.tzid);
  component.addProperty(property);
}

function adjustSeries(root: Component, master: Component, entries: Component[], before: Time, changingRule: boolean, removeRule: boolean) {
  const exceptions = entries.filter((entry) => entry.hasProperty('recurrence-id'));
  if (removeRule) {
    for (const entry of exceptions) root.removeSubcomponent(entry);
    for (const name of ['exdate', 'rdate', 'exrule']) master.removeAllProperties(name);
    return;
  }
  const after = master.getFirstPropertyValue('dtstart') as Time;
  if (before.toString() === after.toString() && before.zone.tzid === after.zone.tzid && !changingRule) return;
  const adjustments = master.getAllProperties('exdate').concat(master.getAllProperties('rdate'));
  if (!adjustments.length && !exceptions.length) return;
  if (before.isDate !== after.isDate) throw new Error('Clear the recurrence before changing a series with individual changes between timed and all-day.');
  const wallTime = (time: Time) => Date.parse(`${time.toString().slice(0, 19)}${time.isDate ? 'T00:00:00' : ''}Z`);
  const delta = wallTime(after) - wallTime(before);
  function shifted(time: Time) {
    const source = time.isDate || isFloating(time) || isFloating(before) ? time : time.convertToZone(before.zone);
    const wall = new Date(wallTime(source) + delta).toISOString();
    return localTime(root, wall.slice(0, 10), after.isDate ? '' : wall.slice(11, 19), isFloating(after) ? 'floating' : after.zone.tzid);
  }
  for (const property of adjustments) {
    const values = property.getValues();
    if (values.some((value) => !(value instanceof ICAL.Time))) {
      throw new Error('This series uses custom recurrence periods. Keep its original schedule to edit the other details.');
    }
    master.removeProperty(property);
    for (const value of values as Time[]) recurrenceProperty(master, property.name as 'exdate' | 'rdate', shifted(value));
  }
  for (const entry of exceptions) {
    const anchor = shifted(entry.getFirstPropertyValue('recurrence-id') as Time);
    timeProperty(entry, 'recurrence-id', anchor, true);
    if (changingRule) recurrenceProperty(master, 'rdate', anchor);
  }
}

export function editCalendarEvent(occurrence: CalendarOccurrence, scope: 'series' | 'instance', draft: EventDraft | null) {
  if (!occurrence.writable) throw new Error('This calendar event is read-only.');
  const root = parseCalendar(occurrence.source.data);
  const entries = root.getAllSubcomponents('vevent').filter((entry) => text(entry, 'uid') === occurrence.uid);
  const master = entries.find((entry) => !entry.hasProperty('recurrence-id'));
  if (!master) throw new Error('The original event could not be found.');
  if (scope === 'series') {
    if (!draft) return null;
    const before = (master.getFirstPropertyValue('dtstart') as Time).clone();
    const changingRule = occurrence.series.repeat !== draft.repeat;
    updateEvent(root, master, draft, occurrence.series);
    adjustSeries(root, master, entries, before, changingRule, changingRule && !draft.repeat);
  } else {
    if (!occurrence.recurrence) throw new Error('Choose a recurring occurrence first.');
    const anchor = occurrence.recurrence;
    const existing = entries.find((entry) => {
      const id = entry.getFirstPropertyValue('recurrence-id');
      return id instanceof ICAL.Time && identity(id) === identity(anchor);
    });
    if (!draft) {
      if (existing) root.removeSubcomponent(existing);
      recurrenceProperty(master, 'exdate', anchor);
      master.updatePropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true));
      master.updatePropertyWithValue('sequence', (Number(master.getFirstPropertyValue('sequence')) || 0) + 1);
    } else {
      const component = existing ?? new ICAL.Component(JSON.parse(JSON.stringify(master.toJSON())));
      if (!existing) root.addSubcomponent(component);
      for (const name of ['rrule', 'exrule', 'rdate', 'exdate']) component.removeAllProperties(name);
      const recurrence = timeProperty(component, 'recurrence-id', anchor, true);
      const series = new ICAL.Event(master);
      if (!existing) {
        const original = exactProviderTime(series, 'dtstart', anchor);
        if (original !== anchor) recurrence.setParameter('x-plaindo-instant', original.toJSDate().toISOString());
      }
      const schedule = existing ? true : { start: anchor, end: anchor.clone() };
      if (schedule !== true) schedule.end.addDuration(series.duration);
      updateEvent(root, component, draft, occurrence.draft, schedule);
    }
  }
  return root.toString();
}
