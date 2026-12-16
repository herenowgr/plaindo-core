// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import { CalDavError, calendarOccurrences, calendarSearchEntries, changeCalendarEvent, createCalendarEvent,
  discoverCalendars, fetchCalendarEvents } from '@plaindo/dav-core';

const base = 'https://calendar.example.test';
const endpoint = base + '/dav/';
const principal = base + '/principal/';
const home = base + '/calendars/';
const personal = home + 'personal/';
const work = home + 'work/';

const xml = (body) => `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${body}</d:multistatus>`;
const entry = (href, props) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop>` +
  '<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>';
const collection = (href, privilege) => entry(href, '<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>' +
  '<d:displayname>Work &amp; personal</d:displayname><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>' +
  `<d:current-user-privilege-set><d:privilege><d:${privilege}/></d:privilege></d:current-user-privilege-set>`);
const multistatus = (body) => ({ status: 207, text: xml(body) });

test('a direct calendar returns only that calendar and decodes names', async () => {
  const calls = [];
  const calendars = await discoverCalendars(personal, async (request) => {
    calls.push([request.url, request.depth]);
    return multistatus(collection(personal, 'write'));
  });
  assert.deepEqual(calls, [[personal, 0]]);
  assert.deepEqual(calendars.map(({ url, name, access }) => [url, name, access]), [[personal, 'Work & personal', 'writable']]);
});

test('general discovery follows well-known, principal and home, and deduplicates by collection URL', async () => {
  const responses = new Map([
    [endpoint, { status: 404 }],
    [base + '/.well-known/caldav', { status: 301, location: '/service/' }],
    [base + '/service/', multistatus(entry('/service/', '<d:current-user-principal><d:href>/principal/</d:href></d:current-user-principal>'))],
    [principal, multistatus(entry(principal, '<c:calendar-home-set><d:href>/calendars/</d:href></c:calendar-home-set>'))],
    [home, multistatus(collection(personal, 'write') + collection(work, 'read') + collection(work.slice(0, -1), 'read'))],
  ]);
  const retrieve = (request) => {
    assert.equal(request.depth, request.url === home ? 1 : 0);
    assert.ok(responses.has(request.url), request.url);
    return responses.get(request.url);
  };
  const calendars = await discoverCalendars(endpoint, retrieve);
  assert.deepEqual(calendars.map(({ url, name, access }) => [url.replace(/\/$/u, ''), name, access]), [
    [personal.slice(0, -1), 'Work & personal', 'writable'], [work.slice(0, -1), 'Work & personal', 'read-only'],
  ]);
  responses.set(home, multistatus(''));
  assert.deepEqual(await discoverCalendars(endpoint, retrieve), []);
});

test('discovery propagates access errors and timeouts and rejects a redirect loop or another site', async () => {
  for (const status of [401, 403]) {
    await assert.rejects(discoverCalendars(endpoint, async () => ({ status })),
      (error) => error instanceof CalDavError && error.status === status);
  }
  await assert.rejects(discoverCalendars(endpoint, async () => { throw new Error('test timeout'); }), /test timeout/u);
  await assert.rejects(discoverCalendars(endpoint, async () => ({ status: 307, location: endpoint })), /redirected discovery repeatedly/u);
  const calls = [];
  await assert.rejects(discoverCalendars(endpoint, async ({ url }) => {
    calls.push(url);
    return { status: 302, location: 'https://different.example.org/' };
  }), /final CalDAV URL/u);
  assert.deepEqual(calls, [endpoint]);
});

test('DAV XML rejects malformed data, wrong namespaces and declarations of entities', async () => {
  for (const text of ['<d:multistatus xmlns:d="DAV:">', '<multistatus/>',
    '<!DOCTYPE d:multistatus [<!ENTITY test "sample">]>' + xml('')]) {
    await assert.rejects(discoverCalendars(endpoint, async () => ({ status: 207, text })), /valid CalDAV discovery data/u);
  }
});

test('REPORT reads iCalendar without browser globals and stale writes retain the server version', async () => {
  const url = personal + 'walk.ics';
  const data = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:walk', 'DTSTART:20260329T120000Z',
    'SUMMARY:Coffee & walk', 'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
  const xmlData = data.replaceAll('&', '&amp;');
  const events = await fetchCalendarEvents(async ({ method, url: target }) => {
    assert.equal(method, 'REPORT');
    assert.equal(target, personal);
    return multistatus(entry(url, `<d:getetag>"v1"</d:getetag><c:calendar-data>${xmlData}</c:calendar-data>`));
  }, personal);
  assert.deepEqual(events, [{ url, calendar: personal, etag: '"v1"', data: data.replaceAll('\r\n', '\n') }]);
  await assert.rejects(changeCalendarEvent(async (request) => {
    assert.equal(request.method, 'PUT');
    assert.equal(request.etag, '"v1"');
    return { status: 412 };
  }, events[0], data.replace('walk', 'visit')), (error) => error instanceof CalDavError && error.status === 412);
});

test('a cancelled recurrence exception without DTSTART suppresses that occurrence', async () => {
  const url = personal + 'series.ics';
  const data = [
    'BEGIN:VCALENDAR', 'VERSION:2.0',
    'BEGIN:VEVENT', 'UID:daily', 'DTSTART;VALUE=DATE:20260330', 'RRULE:FREQ=DAILY;COUNT=3',
    'SUMMARY:Daily meeting', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:daily', 'RECURRENCE-ID;VALUE=DATE:20260331', 'STATUS:CANCELLED', 'END:VEVENT',
    'END:VCALENDAR', '',
  ].join('\r\n');
  const [resource] = await fetchCalendarEvents(async () =>
    multistatus(entry(url, `<d:getetag>"series"</d:getetag><c:calendar-data>${data}</c:calendar-data>`)), personal);
  assert.ok(resource);
  assert.deepEqual(calendarOccurrences(resource, '2026-03-30', '2026-04-02').map(({ date }) => date), ['2026-03-30', '2026-04-01']);
  assert.deepEqual(calendarSearchEntries(resource).map(({ date }) => date), ['2026-03-30']);
  assert.doesNotMatch(resource.data, /DTSTART;VALUE=DATE:20260331/u);
});

test('create retries confirm saved content after a 412 or a lost response', async () => {
  const data = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:retry', 'DTSTART:20260329T120000Z',
    'SUMMARY:Requested event', 'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
  for (const timeout of [false, true]) {
    const lostResponse = new Error('test timeout');
    let remote = data.replace('Requested event', 'A different version with the same UID');
    const requests = [];
    const transport = async ({ method, create }) => {
      requests.push(method);
      if (method === 'GET') return { status: 200, text: remote };
      assert.equal(create, true);
      if (timeout) throw lostResponse;
      return { status: 412 };
    };
    await assert.rejects(createCalendarEvent(transport, personal, 'retry', data), (error) =>
      timeout ? error === lostResponse : error instanceof CalDavError && error.status === 412);
    assert.deepEqual(requests, ['PUT', 'GET']);
    remote = data.replaceAll('\r\n', '\n');
    await createCalendarEvent(transport, personal, 'retry', data);
  }
});
