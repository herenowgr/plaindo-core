# @plaindo/gtdtxt-dav

Validate whether a GTD.txt record can become a calendar event, describe field losses, produce a draft, and verify a destination before a caller removes the source. It uses both `@plaindo/gtdtxt-core` and `@plaindo/dav-core`.

The caller supplies the collection and transport and keeps approvals and its operation journal. Treat an incomplete transfer as pending until the destination can be reread and verified.

Requires Node.js 20 or later when used from Node. Licensed under [BSD 3-Clause](LICENSE).
