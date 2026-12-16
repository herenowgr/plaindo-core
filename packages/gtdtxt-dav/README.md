# @plaindo/gtdtxt-dav

Validate whether a GTD.txt record can become a calendar event, describe field losses, produce a draft, and verify a destination before a caller removes the source. It uses both `@plaindo/gtdtxt-core` and `@plaindo/dav-core`.

The caller supplies the collection and transport and keeps approvals and its operation journal. Treat an incomplete transfer as pending until the destination can be reread and verified.

The conversion between a task and an event works through the calendar adapter supplied by the caller. A CalDAV account uses the DAV transport. PlainDo's Android Calendar integration uses the Android Calendar Provider adapter and verifies the write against the Provider.

Requires Node.js 20 or later when used from Node. Licensed under [BSD 3-Clause](LICENSE).
