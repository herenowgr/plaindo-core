// SPDX-License-Identifier: BSD-3-Clause
export type CalendarAccess = 'writable' | 'read-only' | 'limited' | 'unknown';
export type CalendarMode = 'read-write' | 'read-only';

export type CalendarCollection = {
  url: string;
  name: string;
  color?: string;
  localColor?: string;
  access: CalendarAccess;
  mode?: CalendarMode;
  sourceLabel?: string;
  supportsEmailReminders?: boolean;
  maxReminders?: number;
  visible: boolean;
};

export type CalendarSettings = {
  calendars: CalendarCollection[];
  defaultCalendar: string | null;
  defaultSelectedAt?: number;
};

export type CalendarAccount = CalendarSettings & {
  /** Identifies a saved CalDAV account; a combined account has none. */
  id?: string;
  provider?: 'android' | 'local';
  /** Changes when Android calendars are disconnected and connected again. */
  connectionId?: string;
  endpoint: string; username: string; revision: string;
};

const calendarColors = ['#17666d', '#a23b76', '#3859b7', '#a45316', '#437223', '#74479c', '#9c3e42', '#286d95'];

/** Identity for collection comparisons. Requests still use the server's selected URL. */
export function calendarCollectionKey(url: string) {
  return url.replace(/\/$/u, '');
}

export function calendarDisplayColor(calendar: CalendarCollection) {
  return calendar.color ?? calendar.localColor;
}

export function canWriteCalendar(calendar: CalendarCollection) {
  return calendar.access === 'writable' && calendar.mode !== 'read-only';
}

function colorKey(color: string) {
  return color.toLowerCase().replace(/^#([0-9a-f]{6})ff$/, '#$1');
}

/** Colors that other accounts already show, so a new account's calendars get different ones. */
export function calendarColorsInUse(accounts: readonly CalendarAccount[]) {
  return accounts.flatMap(({ calendars }) => calendars.flatMap((calendar) => calendarDisplayColor(calendar) ?? []));
}

/** A short name that tells accounts apart: the user name when it is an address, otherwise user name and server. */
export function calendarAccountLabel(account: CalendarAccount) {
  if (account.provider === 'android') return 'Android calendars';
  if (account.provider === 'local') return 'Local calendar';
  let host = account.endpoint;
  try { host = new URL(account.endpoint).host; } catch { /* keep the endpoint */ }
  if (account.username.includes('@')) return account.username;
  return account.username ? `${account.username} · ${host}` : host;
}

export function calendarGroups(account: CalendarAccount) {
  const groups = new Map<string, CalendarCollection[]>();
  for (const calendar of account.calendars) {
    const label = account.provider === 'android' ? calendar.sourceLabel ?? 'Android calendars' : calendarAccountLabel(account);
    const entries = groups.get(label) ?? [];
    entries.push(calendar);
    groups.set(label, entries);
  }
  return [...groups].map(([label, entries]) => ({ label, entries }));
}

export function updateCalendarSettings(
  calendars: CalendarCollection[], defaultCalendar: string | null, defaultSelectedAt?: number, reserved: readonly string[] = [],
): CalendarSettings {
  const taken = new Set([...reserved.map(colorKey),
    ...calendars.flatMap(({ color, localColor }) => [color, localColor].flatMap((value) => value ? [colorKey(value)] : []))]);
  let nextColor = 0;
  const colored = calendars.map((calendar) => {
    if (calendarDisplayColor(calendar)) return calendar;
    let localColor: string;
    do {
      // Distribute additional colors across RGB when the main palette is full.
      const rgb = ((nextColor + 1) * 0x9e3779) % 0x1000000;
      localColor = calendarColors[nextColor] ?? `#${rgb.toString(16).padStart(6, '0')}`;
      nextColor += 1;
    } while (taken.has(localColor));
    taken.add(localColor);
    return { ...calendar, localColor };
  });
  const writable = colored.filter((calendar) => calendar.visible && canWriteCalendar(calendar));
  const preferred = defaultCalendar === null ? undefined
    : writable.find(({ url }) => calendarCollectionKey(url) === calendarCollectionKey(defaultCalendar));
  return { calendars: colored, defaultCalendar: preferred?.url ?? writable[0]?.url ?? null,
    ...(defaultSelectedAt === undefined ? {} : { defaultSelectedAt }) };
}

export function mergeDiscoveredCalendars(discovered: CalendarCollection[], previous?: CalendarSettings,
  reserved: readonly string[] = []): CalendarSettings {
  const saved = new Map(previous?.calendars.map((calendar) => [calendarCollectionKey(calendar.url), calendar]));
  const calendars = discovered.map((calendar) => {
    const preference = saved.get(calendarCollectionKey(calendar.url));
    if (!preference) return calendar;
    return { ...calendar, visible: preference.visible, mode: preference.mode, localColor: preference.localColor };
  });
  return updateCalendarSettings(calendars, previous?.defaultCalendar ?? null, previous?.defaultSelectedAt, reserved);
}

/**
 * One view of every connected account. The default calendar is the one chosen most recently in any account.
 * A calendar URL shown by two accounts appears once, with the account listed first.
 */
export function combineCalendarAccounts(accounts: CalendarAccount[]): CalendarAccount | undefined {
  const first = accounts[0];
  if (!first || accounts.length === 1) return first;
  const preferred = [...accounts].sort((a, b) => (b.defaultSelectedAt ?? 0) - (a.defaultSelectedAt ?? 0))
    .find(({ defaultCalendar }) => defaultCalendar !== null);
  const seen = new Set<string>();
  const owned = accounts.map((account) => ({ account, calendars: account.calendars.filter(({ url }) => {
    const key = calendarCollectionKey(url);
    return !seen.has(key) && !!seen.add(key);
  }) }));
  const names = new Map<string, number>();
  for (const { calendars } of owned) for (const { name } of calendars) names.set(name, (names.get(name) ?? 0) + 1);
  const calendars = owned.flatMap(({ account, calendars }) => calendars.map((calendar) => (names.get(calendar.name) ?? 0) > 1
    ? { ...calendar, name: `${calendar.name} (${calendarAccountLabel(account)})` } : calendar));
  return { ...first, id: undefined, ...updateCalendarSettings(calendars, preferred?.defaultCalendar ?? null),
    revision: JSON.stringify(accounts.map(({ revision }) => revision)) };
}
