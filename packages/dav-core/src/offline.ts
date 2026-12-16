// SPDX-License-Identifier: BSD-3-Clause
import { calendarCollectionKey, canWriteCalendar } from './calendars.ts';
import type { CalendarAccount, CalendarCollection } from './calendars.ts';
import type { EventResource } from './calendarEvents.ts';
import { isStrongEtag } from './etag.ts';
import { CalDavError } from './discovery.ts';
import { calendarEventUrl, fetchCalendarEvents, matchesOpenXchangeWrite, readCalendarEvent, sameCalendarData, writeCalendarEvent } from './events.ts';
import type { EventTransport, fetchCalendarChanges } from './events.ts';

type Conflict = { id: string; server: EventResource | null };
export type CalendarChange = {
  calendar: string;
  url: string;
  base: EventResource | null;
  data: string | null;
  attempt?: { data: string | null };
  conflict?: Conflict;
};
export type CalendarCache = {
  calendars: string[]; resources: EventResource[]; changes: CalendarChange[]; lastRefresh?: number;
  /** Collection version (sync-token, CTag) at the last full download, per calendar URL. */
  versions?: Record<string, string>;
};
export const emptyCalendarCache: CalendarCache = { calendars: [], resources: [], changes: [] };
export type CalendarCacheStore = {
  read(): Promise<CalendarCache>;
  update(edit: (cache: CalendarCache) => CalendarCache, editingUrl?: string): Promise<CalendarCache>;
};

/** Keep event resource URLs and ETags intact when a collection is rediscovered under another spelling. */
export function withCurrentCalendarAddresses(cache: CalendarCache, calendars: readonly CalendarCollection[]): CalendarCache {
  const selected = new Map(calendars.map(({ url }) => [calendarCollectionKey(url), url]));
  const address = (url: string) => selected.get(calendarCollectionKey(url)) ?? url;
  const resource = (entry: EventResource) => {
    const calendar = address(entry.calendar);
    return entry.calendar === calendar ? entry : { ...entry, calendar };
  };
  const resources = cache.resources.map(resource);
  const changes = cache.changes.map((entry) => {
    const calendar = address(entry.calendar);
    const base = entry.base && resource(entry.base);
    const server = entry.conflict?.server && resource(entry.conflict.server);
    if (calendar === entry.calendar && base === entry.base && server === entry.conflict?.server) return entry;
    return { ...entry, calendar, base, ...(entry.conflict && { conflict: { ...entry.conflict, server: server ?? null } }) };
  });
  const renamed = cache.calendars.some((url) => address(url) !== url);
  const versions = cache.versions && Object.fromEntries(Object.entries(cache.versions).filter(([url]) => address(url) === url));
  if (!renamed && (!versions || Object.keys(versions).length === Object.keys(cache.versions ?? {}).length) &&
      resources.every((entry, index) => entry === cache.resources[index]) &&
      changes.every((entry, index) => entry === cache.changes[index])) return cache;
  return { ...cache, calendars: [...new Set(cache.calendars.map(address))], resources, changes, versions };
}

export type CalendarWritePolicy = (calendar: string) => {
  matchesWrite: (received: string | null, sent: string | null) => boolean;
  versionOnly?: boolean;
} | undefined;

function canQueue(account: CalendarAccount, url: string) {
  return account.calendars.some((calendar) =>
    calendarCollectionKey(calendar.url) === calendarCollectionKey(url) && calendar.visible && canWriteCalendar(calendar));
}

/** Changes already waiting are sent even after their calendar is hidden: hiding only changes what is shown. */
function canSend(account: CalendarAccount, url: string) {
  return account.calendars.some((calendar) =>
    calendarCollectionKey(calendar.url) === calendarCollectionKey(url) && canWriteCalendar(calendar));
}

function withResource(cache: CalendarCache, url: string, remote: EventResource | null): CalendarCache {
  const resources = cache.resources.filter((resource) => resource.url !== url);
  return { ...cache, resources: remote ? [...resources, remote] : resources };
}

function withChange(cache: CalendarCache, url: string, edit: (change: CalendarChange) => CalendarChange | null): CalendarCache {
  return { ...cache, changes: cache.changes.flatMap((change) => {
    const updated = change.url === url ? edit(change) : change;
    return updated ? [updated] : [];
  }) };
}

export function cacheTransferReceipt(store: CalendarCacheStore, url: string, remote: EventResource | null) {
  return store.update((cache) => {
    const previous = cache.resources.find((entry) => entry.url === url);
    if (!previous && !remote || previous?.data === remote?.data && previous?.etag === remote?.etag) return cache;
    return withResource(cache, url, remote);
  });
}

/** Older versions could separately queue a transfer's create. Only discard that exact draft. */
export function cancelQueuedTransferCreate(store: CalendarCacheStore, url: string, calendar: string, data: string) {
  return store.update((cache) => {
    const pending = cache.changes.find((item) => item.url === url);
    if (!pending) return cache;
    if (calendarCollectionKey(pending.calendar) !== calendarCollectionKey(calendar) || pending.base || !sameCalendarData(pending.data, data) ||
        (pending.attempt && !sameCalendarData(pending.attempt.data, data))) {
      throw new Error('This event has an independent calendar change. Review it before stopping the transfer.');
    }
    return withChange(cache, url, () => null);
  });
}

function localEvent(change: CalendarChange): EventResource | null {
  if (change.data === null || change.conflict?.server === null) return null;
  return { calendar: change.calendar, url: change.url, data: change.data, pending: true, conflicted: !!change.conflict };
}

export function visibleCalendarEvents(cache: Pick<CalendarCache, 'resources' | 'changes'>) {
  const pending = new Set(cache.changes.map(({ url }) => url));
  return [
    ...cache.resources.filter(({ url }) => !pending.has(url)),
    ...cache.changes.flatMap((change) => localEvent(change) ?? []),
  ];
}

export async function refreshCalendarEventVersion(
  store: CalendarCacheStore, account: CalendarAccount, transport: EventTransport, source: EventResource,
) {
  if (!canQueue(account, source.calendar)) throw new Error('This calendar is read-only.');
  function currentResource(cache: CalendarCache) {
    if (cache.changes.some(({ url }) => url === source.url)) {
      throw new Error('This event has a pending change. Open it again after syncing.');
    }
    const resource = cache.resources.find(({ calendar, url }) =>
      calendarCollectionKey(calendar) === calendarCollectionKey(source.calendar) && url === source.url);
    if (!resource) throw new Error('This event is no longer available.');
    return resource;
  }
  const before = currentResource(await store.read());
  if (isStrongEtag(before.etag)) return before;
  const calendar = account.calendars.find(({ url }) =>
    calendarCollectionKey(url) === calendarCollectionKey(before.calendar))?.url ?? before.calendar;
  const remote = await readCalendarEvent(transport, calendar, source.url);
  if (!remote) throw new Error('This event is no longer on the server.');
  if (!remote.etag) throw new Error('The server did not provide the version PlainDo needs to save changes safely.');
  await store.update((cache) => {
    const current = currentResource(cache);
    if (current.etag !== before.etag || current.data !== before.data) {
      throw new Error('This event changed during the check. Open it again before editing.');
    }
    return withResource(cache, source.url, remote);
  });
  return remote;
}

export async function queueCalendarEvent(
  store: CalendarCacheStore, account: CalendarAccount, entry: { calendar: string; id: string; data: string } |
    { source: EventResource; data: string | null },
) {
  const source = 'source' in entry ? entry.source : null;
  const calendar = 'calendar' in entry ? entry.calendar : entry.source.calendar;
  const url = 'id' in entry ? calendarEventUrl(calendar, entry.id) : entry.source.url;
  if (!canQueue(account, calendar)) throw new Error('Choose a visible writable calendar.');
  return store.update((cache) => {
    const pending = cache.changes.find((item) => item.url === url);
    const server = cache.resources.find((resource) => resource.url === url) ?? null;
    const current = pending ? localEvent(pending) : server;
    if (pending?.conflict || (source ? !current || !sameCalendarData(current.data, source.data) ||
      (!source.pending && current.etag !== source.etag) ||
      (!current.etag && !current.pending) : !!current)) {
      throw new Error('This event changed. Open it again before saving.');
    }
    if (pending) {
      return withChange(cache, url, (change) => !change.attempt && sameCalendarData(change.base?.data ?? null, entry.data)
        ? null : { ...change, data: entry.data });
    }
    return { ...cache, changes: [...cache.changes, { calendar, url, base: server, data: entry.data }] };
  }, url);
}

export async function resolveCalendarConflict(
  store: CalendarCacheStore, account: CalendarAccount, url: string, id: string, choice: 'server' | 'device',
) {
  return store.update((cache) => {
    const change = cache.changes.find((item) => item.url === url);
    if (!change?.conflict || change.conflict.id !== id) throw new Error('This conflict changed. Review it again.');
    const { server } = change.conflict;
    if (choice === 'device' && (!canQueue(account, change.calendar) || (server && !server.etag))) {
      throw new Error('This calendar cannot be written to right now.');
    }
    return withChange(withResource(cache, url, server), url, (item) => choice === 'server' ? null :
      { calendar: item.calendar, url: item.url, data: item.data, base: server });
  });
}

function confirm(store: CalendarCacheStore, item: CalendarChange, server: EventResource | null, sent: string | null) {
  return store.update((cache) => {
    if (item.conflict && !cache.changes.some((change) => change.url === item.url && change.conflict?.id === item.conflict?.id)) return cache;
    return withChange(withResource(cache, item.url, server), item.url, (current) =>
      sameCalendarData(current.data, sent)
        ? null
        : { calendar: current.calendar, url: current.url, data: current.data, base: server });
  });
}

function recordConflict(store: CalendarCacheStore, item: CalendarChange, server: EventResource | null) {
  const conflict = { id: crypto.randomUUID(), server };
  return store.update((cache) => withChange(cache, item.url, (current) =>
    current.conflict?.id === item.conflict?.id ? { ...current, conflict } : current));
}

async function sendChange(store: CalendarCacheStore, transport: EventTransport, queued: CalendarChange, allowed: () => boolean, writePolicy?: CalendarWritePolicy) {
  const policy = writePolicy?.(queued.calendar);
  const isReceipt = (remote: string | null, sent: string | null) => sameCalendarData(remote, sent) ||
    (policy?.matchesWrite ?? matchesOpenXchangeWrite)(remote, sent);
  let item: CalendarChange | undefined = queued;
  while (item) {
    const { calendar, url, base, attempt }: CalendarChange = item;
    const read = () => readCalendarEvent(transport, calendar, url);
    // A first create uses If-None-Match: *. Let the server check absence atomically, then verify its reply.
    // Retries still read first to reconcile a create whose response may have been lost.
    const newCreate = !policy?.versionOnly && !base && !attempt && !item.conflict && item.data !== null;
    const server = newCreate ? null : await read();
    const remoteData = server?.data ?? null;
    if (item.conflict) {
      const previous = item.conflict.server;
      const previousReceipt = !server && previous && attempt && isReceipt(previous.data, attempt.data) &&
        sameCalendarData(item.data, attempt.data);
      if (sameCalendarData(remoteData, item.data) || previousReceipt) {
        await confirm(store, item, server, item.data);
      } else if (attempt && isReceipt(remoteData, attempt.data)) {
        await confirm(store, item, server, attempt.data);
      } else if (server?.etag !== previous?.etag || !sameCalendarData(remoteData, previous?.data ?? null)) {
        await recordConflict(store, item, server);
      }
      return;
    }
    if (attempt && isReceipt(remoteData, attempt.data)) {
      const saved = await confirm(store, item, server, attempt.data);
      item = saved.changes.find((change) => change.url === url && !change.conflict);
      continue;
    }
    if (sameCalendarData(remoteData, item.data)) {
      const saved = await confirm(store, item, server, item.data);
      item = saved.changes.find((change) => change.url === url);
      continue;
    }
    const unchanged = policy?.versionOnly
      ? (!server && !base) || !!(server?.etag && server.etag === base?.etag)
      : (server?.etag && server.etag === base?.etag) || sameCalendarData(remoteData, base?.data ?? null);
    // XML normalizes the REPORT body's line endings. If-Match still checks the exact server version.
    const writeBase = server && !server.etag && isStrongEtag(base?.etag) &&
      server.data.replace(/\r\n?/gu, '\n') === base.data.replace(/\r\n?/gu, '\n') ? { ...server, etag: base.etag } : server;
    if (!unchanged || (writeBase && !writeBase.etag)) {
      await recordConflict(store, item, server);
      return;
    }

    // Save the exact request before sending it so a lost response can be reconciled after restart.
    const started = await store.update((cache) => withChange(cache, url, (current) =>
      current.attempt ? current : { ...current, attempt: { data: current.data } }));
    item = started.changes.find((change) => change.url === url);
    if (!item?.attempt) return;
    const sent = item.attempt.data;
    if (sameCalendarData(remoteData, sent)) {
      const saved = await confirm(store, item, server, sent);
      item = saved.changes.find((change) => change.url === url);
      continue;
    }
    let tag: string | undefined;
    if (!allowed()) return;
    try { tag = await writeCalendarEvent(transport, calendar, url, writeBase, sent); }
    catch (error) {
      if (!(error instanceof CalDavError) || error.status !== 412) throw error;
    }
    const savedOnServer = await read();
    if (!isReceipt(savedOnServer?.data ?? null, sent) && (!tag || tag !== savedOnServer?.etag)) {
      await recordConflict(store, item, savedOnServer);
      return;
    }
    const saved = await confirm(store, item, savedOnServer, sent);
    item = saved.changes.find((change) => change.url === url);
  }
}

const describeFailure = (error: unknown) => error instanceof Error ? error.message : 'Calendar sync failed.';
const isOffline = (error: unknown) => /unreachable|offline/i.test(describeFailure(error));

export async function flushCalendarChanges(
  store: CalendarCacheStore, account: CalendarAccount, transport: EventTransport,
  canStartWrite: (url: string) => boolean = () => true,
  writePolicy?: CalendarWritePolicy,
) {
  const errors = new Set<string>();
  const current = await store.read();
  const cache = withCurrentCalendarAddresses(current, account.calendars) === current
    ? current : await store.update((latest) => withCurrentCalendarAddresses(latest, account.calendars));
  for (const change of cache.changes) {
    if (!canStartWrite(change.url)) continue;
    if (change.conflict) {
      if (!account.calendars.some(({ url, visible }) => url === change.calendar && visible)) continue;
    } else if (!canSend(account, change.calendar)) {
      errors.add('Some changes are waiting for a writable calendar.');
      continue;
    }
    try { await sendChange(store, transport, change, () => canStartWrite(change.url), writePolicy); }
    catch (error) {
      errors.add(describeFailure(error));
      if (isOffline(error)) return { errors, offline: true };
    }
  }
  return { errors, offline: false };
}

function sameSnapshot(
  before: ReadonlyMap<string, EventResource>, after: readonly EventResource[],
) {
  return after.length === before.size && after.every(({ url, calendar, data, etag }) => {
    const saved = before.get(url);
    return saved?.calendar === calendar && saved.data === data && saved.etag === etag;
  });
}

export async function syncCalendarCache(
  store: CalendarCacheStore, account: CalendarAccount, transport: EventTransport, fetchEvents = fetchCalendarEvents,
  versionOf?: (transport: EventTransport, calendar: string) => Promise<string | undefined>,
  onRefresh: (at: number) => void = () => {},
  canStartWrite?: (url: string) => boolean,
  serialize: <T>(task: () => Promise<T>) => Promise<T> = (task) => task(),
  active: () => boolean = () => true,
  writePolicy?: CalendarWritePolicy,
  readChanges?: typeof fetchCalendarChanges,
) {
  const { errors, offline } = await serialize(() => flushCalendarChanges(store, account, transport, canStartWrite, writePolicy));
  if (offline || !active()) return [...errors];
  const visible = account.calendars.filter((calendar) => calendar.visible);
  const snapshots = new Map<string, EventResource[]>();
  const versions = new Map<string, string | undefined>();
  const deltas = new Map<string, ReadonlySet<string>>();
  const incomplete = new Set<string>();
  const known = await store.read();
  let unchanged = 0;
  for (const calendar of visible) {
    if (!active()) return [...errors];
    try {
      const previous = known.versions?.[calendar.url];
      const cached = known.calendars.includes(calendar.url);
      const delta = cached && readChanges ? await readChanges(transport, calendar.url, previous) : undefined;
      if (delta && typeof delta !== 'string') {
        if (!delta.replaced.size && delta.version === previous) { unchanged++; continue; }
        snapshots.set(calendar.url, delta.events);
        deltas.set(calendar.url, delta.replaced);
        versions.set(calendar.url, delta.version);
        continue;
      }
      // Skip the download when the collection reports the same version as at the last full download.
      const reported = versionOf ? await versionOf(transport, calendar.url) : undefined;
      // Remember an unsupported REPORT while keeping the existing CTag/version check.
      const version = reported !== undefined && (delta === 'unsupported' || previous?.startsWith('full-only:'))
        ? 'full-only:' + reported : reported;
      if (!delta && version !== undefined && previous === version && cached) {
        unchanged++;
        continue;
      }
      const snapshot = await fetchEvents(transport, calendar.url);
      snapshots.set(calendar.url, snapshot);
      // A partial answer keeps the last copy of the unread events and is not remembered as this version, so it is read again.
      for (const url of snapshot.incomplete ?? []) incomplete.add(url);
      versions.set(calendar.url, snapshot.incomplete?.length ? undefined : version);
    }
    catch (error) {
      errors.add(describeFailure(error));
      if (isOffline(error)) break;
    }
  }
  if (!active()) return [...errors];
  let refreshedAt = visible.length && !incomplete.size && snapshots.size + unchanged === visible.length ? Date.now() : undefined;
  if (snapshots.size) {
    await serialize(() => store.update((current) => {
      if (!active()) { refreshedAt = undefined; return current; }
      const accepted = new Map(snapshots);
      if (current !== known) {
        for (const url of snapshots.keys()) {
          // A move, a write receipt, or a targeted GET can finish before a slow REPORT.
          const before = new Map(known.resources.filter((entry) => entry.calendar === url).map((entry) => [entry.url, entry]));
          if (known.versions?.[url] !== current.versions?.[url] ||
            known.calendars.includes(url) !== current.calendars.includes(url) ||
            !sameSnapshot(before, current.resources.filter((entry) => entry.calendar === url))) accepted.delete(url);
        }
      }
      if (accepted.size !== snapshots.size) refreshedAt = undefined;
      if (!accepted.size) return current;
      const stored = { ...current.versions };
      for (const url of accepted.keys()) {
        const version = versions.get(url);
        if (version === undefined) delete stored[url];
        else stored[url] = version;
      }
      const previous = new Map(current.resources.map((resource) => [resource.url, resource]));
      const calendars = [...new Set([...current.calendars, ...accepted.keys()])];
      const resources = [...current.resources.filter((resource) => {
        if (!accepted.has(resource.calendar)) return true;
        const replaced = deltas.get(resource.calendar);
        if (replaced) return !replaced.has(resource.url);
        return incomplete.has(resource.url) && !accepted.get(resource.calendar)!.some(({ url }) => url === resource.url);
      }),
        ...[...accepted.values()].flat().map((resource) => {
          const cached = previous.get(resource.url);
          return !resource.etag && cached?.calendar === resource.calendar && isStrongEtag(cached.etag) &&
            sameCalendarData(resource.data, cached.data) ? { ...resource, etag: cached.etag } : resource;
        })];
      const oldVersions = current.versions ?? {};
      if ((current.lastRefresh !== undefined || refreshedAt === undefined) && calendars.length === current.calendars.length &&
          sameSnapshot(previous, resources) && Object.keys(stored).length === Object.keys(oldVersions).length &&
          Object.keys(stored).every((url) => stored[url] === oldVersions[url])) return current;
      return { ...current, lastRefresh: refreshedAt ?? current.lastRefresh, versions: stored, calendars, resources };
    }));
  }
  if (incomplete.size) errors.add('The server returned an incomplete calendar. Previously saved events were kept.');
  if (active() && refreshedAt !== undefined) onRefresh(refreshedAt);
  return [...errors];
}
