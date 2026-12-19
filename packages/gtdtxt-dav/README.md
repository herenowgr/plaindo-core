# @plaindo/gtdtxt-dav

Validate whether a GTD.txt record can become a calendar event, describe field losses, produce a draft, and verify a destination before a caller removes the source. It uses both `@plaindo/gtdtxt-core` and `@plaindo/dav-core`.

The caller supplies the collection and transport and keeps approvals and its operation journal. Treat an incomplete transfer as pending until the destination can be reread and verified.

The conversion between a task and an event works through the calendar adapter supplied by the caller. A CalDAV account uses the DAV transport.

Requires Node.js 22.18 or later in the Node 22 line, or Node.js 24 and later when used from Node. Licensed under [MIT License](LICENSE).
