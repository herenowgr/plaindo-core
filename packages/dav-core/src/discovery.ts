// SPDX-License-Identifier: BSD-3-Clause
import { SaxesParser } from 'saxes';
import { calendarCollectionKey } from './calendars.ts';
import type { CalendarAccess, CalendarCollection } from './calendars.ts';

const dav = 'DAV:';
const caldav = 'urn:ietf:params:xml:ns:caldav';
const apple = 'http://apple.com/ns/ical/';
const discoveryProperties = '<d:current-user-principal/><d:principal-URL/><c:calendar-home-set/>';
const calendarProperties = '<d:resourcetype/><d:displayname/><d:current-user-privilege-set/>' +
  '<c:supported-calendar-component-set/><a:calendar-color/>';

export class CalDavError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

export type CalendarTransport = (request: { url: string; depth: 0 | 1; body: string }) =>
  Promise<{ status: number; text?: string; location?: string }>;

type XmlElement = {
  localName: string;
  namespaceURI: string;
  children: XmlElement[];
  content: (string | XmlElement)[];
  attributes: ReadonlyMap<string, string>;
  readonly textContent: string;
};

function parseXml(text: string) {
  const elements: XmlElement[] = [];
  let root: XmlElement | undefined;
  const parser = new SaxesParser({ xmlns: true });
  const invalidXml = () => { throw new CalDavError('The server did not return valid CalDAV discovery data.'); };
  parser.on('error', invalidXml);
  parser.on('doctype', invalidXml);
  parser.on('opentag', ({ local, uri, attributes }) => {
    const element: XmlElement = {
      localName: local,
      namespaceURI: uri,
      children: [],
      content: [],
      attributes: new Map(Object.values(attributes).filter((attribute) => !attribute.uri)
        .map((attribute) => [attribute.local, attribute.value])),
      get textContent() { return this.content.map((part) => typeof part === 'string' ? part : part.textContent).join(''); },
    };
    const parent = elements.at(-1);
    if (parent) {
      parent.children.push(element);
      parent.content.push(element);
    } else {
      root = element;
    }
    elements.push(element);
  });
  const append = (value: string) => { elements.at(-1)?.content.push(value); };
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', () => { elements.pop(); });
  parser.write(text).close();
  return root;
}

function children(element: XmlElement, namespace: string, name: string) {
  return element.children.filter((child) => child.namespaceURI === namespace && child.localName === name);
}

function child(element: XmlElement, namespace: string, name: string) {
  return children(element, namespace, name)[0];
}

/**
 * Providers such as iCloud answer on one host and keep calendars on another host of the same domain
 * (caldav.icloud.com, p12-caldav.icloud.com). Follow those only over HTTPS. The Android plugin, which holds
 * the password, checks the registrable domain against the public suffix list before sending it.
 */
export function sameCalDavSite(url: URL, base: URL) {
  if (url.protocol !== 'https:' || base.protocol !== 'https:' || url.port !== base.port) return false;
  const labels = (host: string) => /^[\d.]+$|:/u.test(host) ? [] : host.split('.');
  const [first, second] = [labels(url.hostname), labels(base.hostname)];
  return first.length >= 2 && second.length >= 2 && first.slice(-2).join('.') === second.slice(-2).join('.');
}

function resolve(value: string, base: string): string | undefined {
  try {
    const url = new URL(value, base);
    const from = new URL(base);
    if ((url.origin === from.origin || sameCalDavSite(url, from)) && !url.username && !url.password && !url.hash && !url.search) return url.href;
  } catch { /* Skip malformed references. */ }
}

export function parseCalDavMultistatus(text: string, base: string, requireAddress = false, report?: { syncToken?: string }) {
  const root = parseXml(text);
  if (!root || root.namespaceURI !== dav || root.localName !== 'multistatus') {
    throw new CalDavError('The server did not return valid CalDAV discovery data.');
  }
  if (report) {
    const tokens = children(root, dav, 'sync-token');
    if (tokens.length === 1 && !tokens[0].children.length) report.syncToken = tokens[0].textContent.trim();
  }
  return children(root, dav, 'response').flatMap((response) => {
    const href = child(response, dav, 'href')?.textContent?.trim();
    const url = href && resolve(href, base);
    if (!url) {
      if (requireAddress) throw new CalDavError('The server returned an incomplete calendar.');
      return [];
    }
    const status = child(response, dav, 'status')?.textContent?.trim().match(/^HTTP\/\S+\s+(\d{3})(?:\s|$)/u)?.[1];
    const properties = children(response, dav, 'propstat').flatMap((status) => {
      const code = child(status, dav, 'status')?.textContent ?? '';
      const prop = child(status, dav, 'prop');
      return /^HTTP\/\S+\s+200(?:\s|$)/u.test(code.trim()) && prop ? [...prop.children] : [];
    });
    return [{ url, status: status === undefined ? undefined : Number(status),
      property: (namespace: string, name: string) => properties.find((node) => node.namespaceURI === namespace && node.localName === name) }];
  });
}

type Resource = ReturnType<typeof parseCalDavMultistatus>[number];

function hrefs(resource: Resource, namespace: string, name: string) {
  const prop = resource.property(namespace, name);
  return prop ? children(prop, dav, 'href').flatMap((node) => {
    const value = node.textContent?.trim();
    const url = value && resolve(value, resource.url);
    return url ? [url] : [];
  }) : [];
}

function calendarAccess(resource: Resource): CalendarAccess {
  const privileges = resource.property(dav, 'current-user-privilege-set');
  if (!privileges) return 'unknown';
  const names = new Set(children(privileges, dav, 'privilege').flatMap((privilege) => [...privilege.children]
    .filter(({ namespaceURI }) => namespaceURI === dav).map(({ localName }) => localName)));
  if (names.has('write') || names.has('all') || (names.has('bind') && names.has('unbind') && names.has('write-content'))) return 'writable';
  return ['bind', 'unbind', 'write-content', 'write-properties'].some((name) => names.has(name)) ? 'limited' : 'read-only';
}

function readCalendar(resource: Resource): CalendarCollection | undefined {
  const types = resource.property(dav, 'resourcetype');
  if (!types || !child(types, caldav, 'calendar')) return;
  const supported = resource.property(caldav, 'supported-calendar-component-set');
  if (supported && !children(supported, caldav, 'comp').some((item) => item.attributes.get('name') === 'VEVENT')) return;
  const name = resource.property(dav, 'displayname')?.textContent?.trim();
  const path = new URL(resource.url).pathname.replace(/\/$/u, '');
  const fallback = path.slice(path.lastIndexOf('/') + 1);
  const color = resource.property(apple, 'calendar-color')?.textContent?.trim();
  return { url: resource.url, name: name || fallback || 'Calendar', visible: true, access: calendarAccess(resource),
    color: color && /^#[\da-f]{6}(?:[\da-f]{2})?$/iu.test(color) ? color.slice(0, 7) : undefined };
}

export async function discoverCalendars(endpoint: string, request: CalendarTransport): Promise<CalendarCollection[]> {
  async function propfind(start: string, depth: 0 | 1, props: string, optional = false) {
    let url = start;
    const visited = new Set<string>();
    const body = `<d:propfind xmlns:d="${dav}" xmlns:c="${caldav}" xmlns:a="${apple}"><d:prop>${props}</d:prop></d:propfind>`;
    while (!visited.has(url) && visited.size < 8) {
      visited.add(url);
      const response = await request({ url, depth, body });
      if (response.status === 207) return parseCalDavMultistatus(response.text ?? '', url);
      if ([301, 302, 303, 307, 308].includes(response.status) && response.location) {
        const target = resolve(response.location, url);
        if (!target) throw new CalDavError('Use the final CalDAV URL supplied by your calendar provider.', response.status);
        url = target;
        continue;
      }
      if (optional && [404, 405, 501].includes(response.status)) return [];
      if (response.status === 401) throw new CalDavError('Check your CalDAV username and password.', 401);
      if (response.status === 403) throw new CalDavError('This account does not have permission to access the calendar server.', 403);
      throw new CalDavError(`CalDAV discovery returned HTTP ${response.status}.`, response.status);
    }
    throw new CalDavError('The CalDAV server redirected discovery repeatedly. Use its final CalDAV URL.');
  }

  const wellKnown = new URL('/.well-known/caldav', endpoint).href;
  const entries = new Map<string, CalendarCollection>();
  const homeAttempts = new Set<string>();
  function collect(resources: Resource[]) {
    for (const resource of resources) {
      const calendar = readCalendar(resource);
      if (calendar) entries.set(calendarCollectionKey(calendar.url), calendar);
    }
  }

  for (const start of new Set([endpoint, wellKnown])) {
    const resources = await propfind(start, 0, discoveryProperties + calendarProperties, true);
    if (!resources.length) continue;
    if (start === endpoint && resources.length === 1) {
      const selectedCalendar = readCalendar(resources[0]);
      if (selectedCalendar) return [selectedCalendar];
    }
    collect(resources);
    const homes = new Set(resources.flatMap((resource) => hrefs(resource, caldav, 'calendar-home-set')));
    const principals = new Set(resources.flatMap((resource) => [
      ...hrefs(resource, dav, 'current-user-principal'), ...hrefs(resource, dav, 'principal-URL'),
    ]));
    if (!homes.size) for (const principal of principals) {
      if (resources.some(({ url }) => url === principal)) continue;
      const details = await propfind(principal, 0, '<c:calendar-home-set/>', true);
      for (const resource of details) for (const home of hrefs(resource, caldav, 'calendar-home-set')) homes.add(home);
    }
    for (const home of homes.size ? homes : entries.size ? [] : resources.map(({ url }) => url)) {
      if (homeAttempts.has(home)) continue;
      homeAttempts.add(home);
      collect(await propfind(home, 1, calendarProperties, true));
    }
    if (entries.size || homes.size) return [...entries.values()];
  }
  throw new CalDavError('No CalDAV calendar collection was found. Check the server URL.');
}
