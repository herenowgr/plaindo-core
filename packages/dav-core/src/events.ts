// SPDX-License-Identifier: BSD-3-Clause
import ICAL from 'ical.js';
import { parseCalendar } from './calendarEvents.ts';
import type { EventResource } from './calendarEvents.ts';
import { CalDavError, parseCalDavMultistatus } from './discovery.ts';
import { isStrongEtag } from './etag.ts';

export type EventRequest = { calendar: string; url: string } & (
  | { method: 'REPORT' | 'PROPFIND' | 'PUT'; body: string; etag?: string; create?: boolean; reportDepth?: '0' | 'omit' }
  | { method: 'GET' | 'DELETE'; etag?: string }
);
export type EventTransport = (request: EventRequest) => Promise<{ status: number; text?: string; etag?: string }>;

function requireStatus(status: number, expected: number[]) {
  if (expected.includes(status)) return;
  const message = status === 401 ? 'Reconnect to CalDAV to access this calendar.'
    : status === 403 ? 'Your account does not have permission for this change.'
    : status === 412 ? 'This event changed on the server. Refresh the calendar before trying again.'
    : `The CalDAV server returned HTTP ${status}.`;
  throw new CalDavError(message, status);
}

function fileInCalendar(calendar: string, resource: string) {
  const collection = new URL(calendar);
  const url = new URL(resource);
  const prefix = collection.pathname.replace(/\/$/u, '') + '/';
  return collection.origin === url.origin && url.pathname.startsWith(prefix) && /^[^/]+$/u.test(url.pathname.slice(prefix.length));
}

/** A calendar's events. `incomplete` lists entries the server named without their data: keep their last saved copy. */
export type CalendarSnapshot = EventResource[] & { incomplete?: string[] };

const dav = 'DAV:';
const caldav = 'urn:ietf:params:xml:ns:caldav';
const collectionVersion = (token: string, ctag = '') => JSON.stringify(['validated-addresses', token, ctag]);
const xmlText = (value: string) => value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
const incompleteCalendar = () => new CalDavError('The server returned an incomplete calendar.');

function readReportEvent(resource: ReturnType<typeof parseCalDavMultistatus>[number], calendar: string) {
  const { url, status, property } = resource;
  if (status !== undefined) requireStatus(status, [200]);
  const data = property(caldav, 'calendar-data')?.textContent;
  if (!data) throw incompleteCalendar();
  const root = parseCalendar(data);
  const events = root.getAllSubcomponents('vevent');
  if (!events.length && !root.getAllSubcomponents().some((component) =>
    ['vtodo', 'vjournal', 'vfreebusy'].includes(component.name) && component.getFirstPropertyValue('uid'))) throw incompleteCalendar();
  if (events.some((event) => !event.getFirstPropertyValue('uid') ||
    (!(event.getFirstPropertyValue('dtstart') instanceof ICAL.Time) && event.getFirstPropertyValue('status') !== 'CANCELLED'))) {
    throw incompleteCalendar();
  }
  const tag = property(dav, 'getetag')?.textContent?.trim();
  return events.length ? { calendar, url, data, etag: isStrongEtag(tag) ? tag : undefined } : null;
}

export async function fetchCalendarEvents(transport: EventTransport, calendar: string): Promise<CalendarSnapshot> {
  const body = '<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">' +
    '<d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR">' +
    '<c:comp-filter name="VEVENT"/></c:comp-filter></c:filter></c:calendar-query>';
  const response = await transport({ calendar, url: calendar, method: 'REPORT', body });
  requireStatus(response.status, [207]);
  const incomplete = new Set<string>();
  const events = new Map<string, EventResource>();
  const resources = parseCalDavMultistatus(response.text ?? '', calendar, true);
  const calendarPath = calendar.replace(/\/$/u, '');
  let yieldAt = performance.now() + 12;
  for (const { url, status, property } of resources) {
    // Let navigation and typing run during large imports without pacing small, quick reports.
    if (performance.now() >= yieldAt) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      yieldAt = performance.now() + 12;
    }
    if (url.replace(/\/$/u, '') === calendarPath) {
      if (status !== undefined) requireStatus(status, [200]);
      if (property('urn:ietf:params:xml:ns:caldav', 'calendar-data')) {
        throw new CalDavError('The server returned an incomplete calendar.');
      }
      continue;
    }
    if (!fileInCalendar(calendar, url)) throw new CalDavError('The server returned an incomplete calendar.');
    if (incomplete.has(url)) continue;
    const previous = events.get(url);
    // One unreadable entry must not hide the rest of the calendar (BF-44). Conflicting rows for
    // one address are unreadable too: never create duplicate events or guess which version to use.
    try {
      const event = readReportEvent({ url, status, property }, calendar);
      if (!event) throw incompleteCalendar();
      if (previous) {
        if (previous.data === event.data && previous.etag === event.etag) continue;
        throw new CalDavError('The server returned contradictory event versions.');
      }
      events.set(url, event);
    } catch {
      incomplete.add(url);
      events.delete(url);
    }
  }
  if (incomplete.size && !events.size) throw new CalDavError('The server returned an incomplete calendar.');
  const snapshot = [...events.values()];
  return incomplete.size ? Object.assign(snapshot, { incomplete: [...incomplete] }) : snapshot;
}

/**
 * The collection's sync-token (RFC 6578) and CTag, which change whenever an event in it changes.
 * Returns undefined when the server provides neither, so the caller downloads the events.
 */
export async function calendarVersion(transport: EventTransport, calendar: string): Promise<string | undefined> {
  const body = '<d:propfind xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/"><d:prop>' +
    '<d:sync-token/><cs:getctag/></d:prop></d:propfind>';
  const response = await transport({ calendar, url: calendar, method: 'PROPFIND', body });
  if (response.status !== 207) return;
  const [collection] = parseCalDavMultistatus(response.text ?? '', calendar)
    .filter(({ url }) => url.replace(/\/$/u, '') === calendar.replace(/\/$/u, ''));
  if (!collection) return;
  const values = [collection.property('DAV:', 'sync-token'), collection.property('http://calendarserver.org/ns/', 'getctag')]
    .map((node) => node?.textContent?.trim() ?? '');
  // Recheck snapshots accepted before REPORT addresses were validated.
  return values.some(Boolean) ? collectionVersion(values[0], values[1]) : undefined;
}

/** An authoritative delta. Publish its version only with all of its changes. */
export async function fetchCalendarChanges(transport: EventTransport, calendar: string, previous: string | undefined) {
  if (!previous?.startsWith('["validated-addresses",')) return;
  let storedToken: unknown;
  try { [, storedToken] = JSON.parse(previous) as [string, unknown]; }
  catch { return; }
  if (typeof storedToken !== 'string' || !storedToken) return;
  let token = storedToken;
  const changed = new Map<string, boolean>();
  const calendarPath = calendar.replace(/\/$/u, '');
  for (let page = 0; ; page++) {
    if (page === 32) return 'full' as const;
    const body = `<d:sync-collection xmlns:d="DAV:"><d:sync-token>${xmlText(token)}</d:sync-token>` +
      '<d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>';
    const response = await transport({ calendar, url: calendar, method: 'REPORT', reportDepth: '0', body });
    if ([400, 405, 415, 501].includes(response.status)) return 'unsupported' as const;
    if ([403, 409, 410, 422, 507].includes(response.status)) return 'full' as const;
    requireStatus(response.status, [207]);
    const report: { syncToken?: string } = {};
    let more = false;
    const seen = new Set<string>();
    for (const { url, status, property } of parseCalDavMultistatus(response.text ?? '', calendar, true, report)) {
      if (seen.has(url)) throw incompleteCalendar();
      seen.add(url);
      if (url.replace(/\/$/u, '') === calendarPath && status === 507) { more = true; continue; }
      if (!fileInCalendar(calendar, url)) throw incompleteCalendar();
      if (status === 404) changed.set(url, false);
      else if ((status === undefined || status === 200) && property(dav, 'getetag')?.textContent?.trim()) changed.set(url, true);
      else throw incompleteCalendar();
    }
    if (!report.syncToken || (report.syncToken === token && (more || seen.size))) throw incompleteCalendar();
    token = report.syncToken;
    if (!more) break;
  }
  const fetch = [...changed].flatMap(([url, exists]) => exists ? [url] : []);
  const events: EventResource[] = [];
  for (let start = 0; start < fetch.length; start += 100) {
    const requested = new Set(fetch.slice(start, start + 100));
    const hrefs = [...requested].map((url) => `<d:href>${xmlText(new URL(url).pathname)}</d:href>`).join('');
    const body = `<c:calendar-multiget xmlns:d="DAV:" xmlns:c="${caldav}"><d:prop><d:getetag/>` +
      `<c:calendar-data/></d:prop>${hrefs}</c:calendar-multiget>`;
    const response = await transport({ calendar, url: calendar, method: 'REPORT', reportDepth: 'omit', body });
    if ([400, 405, 415, 501].includes(response.status)) return 'unsupported' as const;
    requireStatus(response.status, [207]);
    for (const resource of parseCalDavMultistatus(response.text ?? '', calendar, true)) {
      if (!requested.delete(resource.url)) throw incompleteCalendar();
      if (resource.status === 404) continue;
      const event = readReportEvent(resource, calendar);
      if (event) events.push(event); // Mixed collections can also contain VTODO or VJOURNAL.
    }
    if (requested.size) throw incompleteCalendar();
  }
  return { events, replaced: new Set(changed.keys()), version: token === storedToken ? previous : collectionVersion(token) };
}

export async function readCalendarEvent(transport: EventTransport, calendar: string, url: string): Promise<EventResource | null> {
  if (!fileInCalendar(calendar, url)) throw new Error('Invalid calendar event address.');
  const result = await transport({ calendar, url, method: 'GET' });
  if (result.status === 404) return null;
  requireStatus(result.status, [200]);
  if (!result.text) throw new CalDavError('The server returned an empty event.');
  return { calendar, url, data: result.text, etag: isStrongEtag(result.etag) ? result.etag : undefined };
}

export function calendarEventUrl(calendar: string, id: string) {
  return new URL(`${encodeURIComponent(id)}.ics`, calendar.endsWith('/') ? calendar : calendar + '/').href;
}

type CalendarComponent = [name: string, properties: [name: string, ...unknown[]][], children: CalendarComponent[]];

function normalizedComponent([name, properties, children]: CalendarComponent): CalendarComponent {
  // Servers may rearrange properties and component types when serializing the same iCalendar data.
  const byName = (left: [string, ...unknown[]], right: [string, ...unknown[]]) => left[0].localeCompare(right[0]);
  return [name, [...properties].sort(byName), children.map(normalizedComponent).sort(byName)];
}

function normalizedCalendar(data: string) {
  return calendarKey(ICAL.parse(data));
}

function calendarKey(component: CalendarComponent) {
  return JSON.stringify(normalizedComponent(component), (_, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([first], [second]) => first.localeCompare(second)))
      : value);
}

export function sameCalendarData(first: string | null, second: string | null) {
  if (first === second) return true;
  if (first === null || second === null) return false;
  try { return normalizedCalendar(first) === normalizedCalendar(second); }
  catch { return false; }
}

const serverEventProperties = ['dtstamp', 'created', 'last-modified', 'sequence'];
const defaultEventProperties = { class: 'PUBLIC', priority: 0, transp: 'OPAQUE' };
const seriesProperties = ['rrule', 'rdate', 'exrule', 'exdate'];

// Open-Xchange rewrites event metadata after a PUT and can omit the response ETag.
// Compare the receipt without weakening the comparison of previously stored versions.
export function matchesOpenXchangeWrite(received: string | null, sent: string | null) {
  if (!received || !sent) return false;
  try {
    const root = parseCalendar(received);
    if (!String(root.getFirstPropertyValue('prodid') ?? '').startsWith('-//Open-Xchange//')) return false;
    const submitted = parseCalendar(sent);
    const sentAlarms = submitted.getFirstSubcomponent('vevent')?.getAllSubcomponents('valarm') ?? [];
    const savedAlarms = root.getFirstSubcomponent('vevent')?.getAllSubcomponents('valarm') ?? [];
    const unassigned = sentAlarms.filter((alarm) => !alarm.hasProperty('uid')).map((alarm) => calendarKey(alarm.toJSON()));
    const known = sentAlarms.filter((alarm) => alarm.hasProperty('uid')).map((alarm) => calendarKey(alarm.toJSON()));
    for (const alarm of savedAlarms) {
      if (known.includes(calendarKey(alarm.toJSON()))) continue;
      const uids = alarm.getAllProperties('uid');
      const value = uids[0]?.getFirstValue();
      if (uids.length !== 1 || typeof value !== 'string' || Object.keys(uids[0].jCal[1]).length ||
          !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(value)) continue;
      alarm.removeProperty(uids[0]);
      const corresponding = unassigned.indexOf(calendarKey(alarm.toJSON()));
      if (corresponding >= 0) unassigned.splice(corresponding, 1);
      else alarm.addProperty(uids[0]);
    }
    const fingerprint = (calendar: typeof root) => {
      const entries = calendar.getAllSubcomponents('vevent');
      if (entries.length !== 1) return;
      const [event] = entries;
      if (!event.getFirstPropertyValue('uid') || event.hasProperty('recurrence-id')) return;
      if (calendar.hasProperty('method') || event.hasProperty('attendee') || event.hasProperty('organizer')) return;
      if (event.getAllProperties().some((property) => property.name !== 'dtstart' && property.name !== 'dtend' && property.getParameter('tzid')) ||
          event.getAllSubcomponents().some((component) => component.getAllProperties().some((property) => property.getParameter('tzid')))) return;
      const times = ['dtstart', 'dtend'].map((name) => {
        const property = event.getFirstProperty(name);
        const value = property?.getFirstValue();
        if (!(value instanceof ICAL.Time)) return;
        const tzid = property?.getParameter('tzid');
        if (typeof tzid !== 'string') return value.toString();
        const zone = calendar.getTimeZoneByID(tzid);
        if (!zone) return;
        const zoned = value.clone();
        zoned.zone = zone;
        return zoned.toJSDate().toISOString();
      });
      if (times.some((value) => !value)) return;
      // Matching initial instants is insufficient for a series in a named zone. Compare its
      // time zone rules as well as its recurrence properties, including EXDATE and RDATE.
      const repeats = seriesProperties.some((name) => event.hasProperty(name));
      const usesNamedZone = ['dtstart', 'dtend'].some((name) => event.getFirstProperty(name)?.getParameter('tzid'));
      if (!repeats || !usesNamedZone) calendar.removeAllSubcomponents('vtimezone');
      calendar.removeAllProperties('prodid');
      for (const name of serverEventProperties) event.removeAllProperties(name);
      for (const [name, defaultValue] of Object.entries(defaultEventProperties)) {
        const properties = event.getAllProperties(name);
        if (properties.length === 1 && properties[0].getFirstValue() === defaultValue &&
            Object.keys(properties[0].jCal[1]).length === 0) event.removeProperty(properties[0]);
      }
      const alarms = event.getAllSubcomponents('valarm');
      event.removeAllSubcomponents('valarm');
      alarms.sort((a, b) => calendarKey(a.toJSON()).localeCompare(calendarKey(b.toJSON())));
      for (const alarm of alarms) event.addSubcomponent(alarm);
      return JSON.stringify([times, calendarKey(calendar.toJSON())]);
    };
    const expected = fingerprint(submitted);
    return expected !== undefined && fingerprint(root) === expected;
  } catch { return false; }
}

export async function writeCalendarEvent(transport: EventTransport, calendar: string, url: string, base: EventResource | null, body: string | null) {
  if (base) return changeCalendarEvent(transport, base, body);
  if (body === null) return;
  const response = await transport({ calendar, url, method: 'PUT', body, create: true });
  requireStatus(response.status, [200, 201, 204]);
  return isStrongEtag(response.etag) ? response.etag : undefined;
}

export async function createCalendarEvent(transport: EventTransport, calendar: string, id: string, body: string,
  matchesWrite = matchesOpenXchangeWrite) {
  const url = calendarEventUrl(calendar, id);
  const alreadyCreated = async () => {
    try {
      const saved = await readCalendarEvent(transport, calendar, url);
      return !!saved && (sameCalendarData(saved.data, body) || matchesWrite(saved.data, body));
    } catch { return false; }
  };
  let response;
  try { response = await transport({ calendar, url, method: 'PUT', body, create: true }); }
  catch (failure) {
    if (await alreadyCreated()) return;
    throw failure;
  }
  if (response.status === 412 && await alreadyCreated()) return;
  requireStatus(response.status, [200, 201, 204]);
}

export async function changeCalendarEvent(transport: EventTransport, resource: EventResource, body: string | null) {
  const { calendar, url, etag } = resource;
  if (!fileInCalendar(calendar, url) || !isStrongEtag(etag)) throw new Error('Refresh this calendar before editing the event.');
  const response = await transport(body === null ? { calendar, url, method: 'DELETE', etag } : { calendar, url, method: 'PUT', etag, body });
  requireStatus(response.status, body === null ? [200, 204, 404] : [200, 201, 204]);
  return isStrongEtag(response.etag) ? response.etag : undefined;
}
