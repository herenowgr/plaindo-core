# @plaindo/gtdtxt-core

Parse and write GTD.txt, query Next Actions, and apply collection rules. Supply the collection text yourself and store the returned changes using your application's storage adapter.

```js
import { emptyCollection, saveRecord } from '@plaindo/gtdtxt-core';

const collection = saveRecord(emptyCollection(), {
  destination: 'inbox.txt',
  raw: 'Call the library',
});
```

Requires Node.js 20 or later when used from Node. Licensed under [BSD 3-Clause](LICENSE).
