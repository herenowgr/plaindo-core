# @plaindo/dav-core

CalDAV discovery, versioned reads and writes, WebDAV collections and files, iCalendar recurrence, and portable calendar synchronization. The host supplies Fetch, credential handling and storage for the calendar cache.

```js
import { createDavClient, discoverCalendars, fetchCalendarEvents } from '@plaindo/dav-core';

const dav = createDavClient(endpoint, { fetch: globalThis.fetch, headers: accountHeaders });
const calendars = await discoverCalendars(endpoint, dav.calendarTransport);
if (calendars[0]) {
  const snapshot = await fetchCalendarEvents(dav.eventTransport, calendars[0].url);
  console.log(snapshot);
}
```

For WebDAV, use `stat(url)` for the target metadata and `list(collectionUrl)` for its immediate children. `get`, `head` and `makeCollection` return Fetch responses. `create` sends `If-None-Match: *`. `update` and `remove` require a strong ETag and send `If-Match`. Inspect the response status before committing an operation locally.

`tsdav` 2.5.1 (MIT) builds and sends DAV XML requests with `davRequest` and performs conditional mutations through `createObject`, `updateObject` and `deleteObject`. The Core validates raw multistatus XML with `saxes` to preserve namespace, per-resource status and sync token checks. `ical.js` and `timezones-ical-library` handle calendar data and recurrence. GET and HEAD use Fetch directly so callers can stream the original response. The host transport must honor the supplied abort signal and manual redirect mode. The client limits requests to the configured origin unless the caller explicitly allows additional HTTPS origins.

Requires Node.js 20 or later when used from Node. Licensed under [BSD 3-Clause](LICENSE). The locked distribution of `saxes` 5.0.1 omits its license file, so a [copy of its ISC license](licenses/saxes-5.0.1.txt) accompanies this package.
