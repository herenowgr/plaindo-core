# @plaindo/gtdtxt-core

Parse and write GTD.txt, query Next Actions, and apply collection rules. Supply the collection text yourself and store the returned changes using your application's storage adapter.

See the [GTD.txt record grammar](https://github.com/herenowgr/GTD.txt/blob/main/GRAMMAR.md) for parsing and validation rules. The parser retains malformed metadata, including a bare `after:`. Availability reports malformed prerequisite IDs as blockers. Parsed records with repeated `status:` fields expose `statusWarning` and retain the original fields in order.

```js
import { emptyCollection, saveRecord } from '@plaindo/gtdtxt-core';

const collection = saveRecord(emptyCollection(), {
  destination: 'inbox.txt',
  raw: 'Call the library',
});
```

Requires Node.js 22.18 or later in the Node 22 line, or Node.js 24 and later when used from Node. Licensed under [MIT License](LICENSE).
