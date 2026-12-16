# @plaindo/dav-core

CalDAV discovery, versioned reads and writes, iCalendar recurrence, and portable calendar synchronization. The initial extraction uses `ical.js`, `timezones-ical-library`, and `saxes`. The host supplies HTTP transport, credential handling, URL policy, and storage for the calendar cache.

```js
import { discoverCalendars, fetchCalendarEvents } from '@plaindo/dav-core';

const calendars = await discoverCalendars(endpoint, discoveryTransport);
if (calendars[0]) {
  const snapshot = await fetchCalendarEvents(eventTransport, calendars[0].url);
  console.log(snapshot);
}
```

Discovery receives the URL, depth, and XML body of a PROPFIND. The transport returns a status, response body, and Location where present. The event transport maps create and update requests to `If-None-Match: *` and `If-Match` respectively. The host checks each URL before attaching credentials and preserves the ETag returned by the server.

Requires Node.js 20 or later when used from Node. Licensed under [BSD 3-Clause](LICENSE). The locked distribution of `saxes` 5.0.1 omits its license file, so a [copy of its ISC license](licenses/saxes-5.0.1.txt) accompanies this package.
