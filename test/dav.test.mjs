// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import { CalDavError, DavHttpError, calendarOccurrences, calendarSearchEntries, changeCalendarEvent, createCalendarEvent, createDavClient,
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
  const { calendarTransport } = createDavClient(personal, {
    fetch: async (url, init) => {
      calls.push([url, init.method, init.headers.get('Depth'), init.redirect]);
      return new Response(xml(collection(personal, 'write')), { status: 207 });
    },
  });
  const calendars = await discoverCalendars(personal, calendarTransport);
  assert.deepEqual(calls, [[personal, 'PROPFIND', '0', 'manual']]);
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
  const { calendarTransport } = createDavClient(endpoint, {
    fetch: async (url, init) => {
      const { status, text, location } = retrieve({ url, depth: Number(init.headers.get('Depth')) });
      return new Response(text ?? null, { status, headers: location ? { Location: location } : undefined });
    },
  });
  const calendars = await discoverCalendars(endpoint, calendarTransport);
  assert.deepEqual(calendars.map(({ url, name, access }) => [url.replace(/\/$/u, ''), name, access]), [
    [personal.slice(0, -1), 'Work & personal', 'writable'], [work.slice(0, -1), 'Work & personal', 'read-only'],
  ]);
  responses.set(home, multistatus(''));
  assert.deepEqual(await discoverCalendars(endpoint, calendarTransport), []);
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
  const { eventTransport } = createDavClient(endpoint, {
    fetch: async (target, init) => {
      if (init.method === 'REPORT') {
        assert.equal(target, personal);
        assert.equal(init.headers.get('Depth'), '1');
        return new Response(xml(entry(url, `<d:getetag>"v1"</d:getetag><c:calendar-data>${xmlData}</c:calendar-data>`)), { status: 207 });
      }
      assert.equal(init.method, 'PUT');
      assert.equal(init.headers.get('If-Match'), '"v1"');
      assert.equal(init.headers.get('If-None-Match'), null);
      return new Response(null, { status: 412 });
    },
  });
  const events = await fetchCalendarEvents(eventTransport, personal);
  assert.deepEqual(events, [{ url, calendar: personal, etag: '"v1"', data: data.replaceAll('\r\n', '\n') }]);
  await assert.rejects(changeCalendarEvent(eventTransport, events[0], data.replace('walk', 'visit')),
    (error) => error instanceof CalDavError && error.status === 412);
});

test('WebDAV probes and lists resources with DAV namespaces and rejects invalid multistatus responses', async () => {
  const target = base + '/files/';
  const member = target + '%CE%B1.txt';
  const root = entry('/files/', '<d:resourcetype><d:collection/></d:resourcetype>');
  let others = entry(member, '<d:resourcetype/><d:getetag>W/"old"</d:getetag>');
  const client = createDavClient(target, {
    fetch: async (url, init) => {
      assert.equal(url, target);
      assert.equal(init.method, 'PROPFIND');
      assert.match(init.body, /<d:propfind xmlns:d="DAV:">/u);
      assert.match(init.body, /<d:getetag\s*\/>/u);
      return new Response(xml(root + (init.headers.get('Depth') === '1' ? others : '')), { status: 207 });
    },
  });
  assert.deepEqual(await client.stat(target), { url: target, collection: true, etag: undefined });
  assert.deepEqual(await client.list(target), [{ url: member, collection: false, etag: 'W/"old"' }]);
  others = entry('https://outside.example/files/leak', '<d:resourcetype/>');
  await assert.rejects(client.list(target), /invalid WebDAV listing/u);
  others = '<d:response><d:href>/files/gone</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>';
  await assert.rejects(client.list(target), (error) => error instanceof DavHttpError && error.status === 404);
});

test('WebDAV preserves conditionals, response headers, binary streams and the origin boundary', async () => {
  const target = base + '/files/';
  const member = target + 'image.bin';
  const bytes = Uint8Array.of(0, 0xff, 0x80);
  const abort = new AbortController();
  const calls = [];
  const client = createDavClient(target, {
    signal: abort.signal,
    headers: { Authorization: 'Bearer fixture' },
    fetch: async (url, init) => {
      const { method, headers, body } = init;
      calls.push([method, headers.get('If-Match'), headers.get('If-None-Match')]);
      assert.ok(url === target || url === member);
      assert.equal(headers.get('Authorization'), 'Bearer fixture');
      assert.equal(init.redirect, 'manual');
      assert.equal(init.signal, abort.signal);
      init.signal.throwIfAborted();
      if (method === 'PUT') assert.equal(body, bytes);
      if (method === 'GET') return new Response(bytes);
      if (method === 'DELETE') return new Response(null, { status: 412 });
      if (method === 'MKCOL') return new Response(null, { status: 201, headers: { Location: '/files/' } });
      return new Response(null, { status: method === 'HEAD' ? 200 : 201, headers: { ETag: '"v2"' } });
    },
  });
  assert.equal((await client.create(member, bytes, 'application/octet-stream')).status, 201);
  assert.equal((await client.update(member, bytes, 'application/octet-stream', '"v1"')).headers.get('ETag'), '"v2"');
  assert.equal((await client.remove(member, '"v1"')).status, 412);
  assert.equal((await client.head(member)).headers.get('ETag'), '"v2"');
  const download = await client.get(member);
  assert.equal(download.bodyUsed, false);
  assert.deepEqual(new Uint8Array(await download.arrayBuffer()), bytes);
  assert.equal((await client.makeCollection(target)).headers.get('Location'), '/files/');
  assert.throws(() => client.remove(member, 'W/"v1"'), /strong ETag/u);
  assert.throws(() => client.get('https://outside.example/file'), /allowed origin/u);
  assert.deepEqual(calls, [['PUT', null, '*'], ['PUT', '"v1"', null], ['DELETE', '"v1"', null],
    ['HEAD', null, null], ['GET', null, null], ['MKCOL', null, null]]);
  abort.abort();
  await assert.rejects(client.get(member), { name: 'AbortError' });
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
