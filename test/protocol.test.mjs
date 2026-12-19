// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  actionViews, activateTicklers, closeRecordChange, closureImpact, collectionFiles, deleteRecord, deletionImpact, draftRecordLine, dueDateWarning, emptyCollection, horizonLinks, parseDocument, parseRecord,
  readRecords, recordDueDate, restoreRecord, saveRecord,
} from '@plaindo/gtdtxt-core';
import { weeklyReview } from '@plaindo/gtdtxt-core/models/weeklyReview';
import { newRecordId } from '@plaindo/gtdtxt-core/rules/relationships';
import { serializeDocument } from '@plaindo/gtdtxt-core/serializer/serializeDocument';

const configuredFixture = process.env.PLAINDO_PROTOCOL_COLLECTION;
const siblingFixture = new URL('../../GTD.txt%20Protocol/examples/collection/', import.meta.url);
const parsingFixture = configuredFixture
  ? join(configuredFixture, '..', 'parsing-cases.json')
  : new URL('../parsing-cases.json', siblingFixture);

test('reads the protocol parsing reference cases', {
  skip: !configuredFixture && !existsSync(parsingFixture) && 'The protocol checkout does not contain parsing-cases.json',
}, async (t) => {
  const cases = JSON.parse(readFileSync(parsingFixture, 'utf8'));
  assert.ok(cases.length > 0);

  for (const { name, file, line, expected } of cases) {
    await t.test(name, () => {
      const document = parseDocument(line, file);
      assert.equal(serializeDocument(document), line);
      const { statusWarning, ...record } = document.lines[0].record;
      assert.deepEqual(record, expected.record);
      assert.equal(statusWarning !== undefined, expected.warnings?.includes('status') ?? false);

      if (expected.available !== undefined) {
        const collection = { ...emptyCollection(), [file]: line };
        const records = readRecords(collection);
        const views = actionViews(records, '2026-12-10');
        assert.equal(views.all.length, 1);
        assert.equal(views.next.length === 1, expected.available);
        if (expected.errors?.includes('after')) assert.match(views.all[0].reason, /^Invalid prerequisite/u);
        if (expected.errors?.includes('t')) assert.match(views.all[0].reason, /^Start date/u);
        if (expected.warnings?.includes('due')) assert.ok(dueDateWarning(records[0]));
      }
    });
  }
});

test('preserves the shared example collection and its availability results', {
  skip: !configuredFixture && !existsSync(siblingFixture) && 'The sibling protocol checkout is unavailable',
}, () => {
  const collection = Object.fromEntries(collectionFiles.map((file) => [
    file, readFileSync(configuredFixture ? join(configuredFixture, file) : new URL(file, siblingFixture), 'utf8'),
  ]));
  for (const [file, text] of Object.entries(collection)) {
    assert.equal(serializeDocument(parseDocument(text)), text, file);
  }
  assert.deepEqual(actionViews(readRecords(collection), '2026-12-10').all
    .filter(({ reason }) => reason)
    .map(({ record }) => record.description)
    .sort(), [
    'Book flights', 'Book the dentist', 'Book the meetup venue', 'Check the backup', 'Choose the meetup date',
    'Create slides', 'Label the boxes', 'Move furniture back', 'Move house', 'Order the boxes', 'Pack the books',
    'Paint bedroom', 'Plan the holiday', 'Plan the trip', 'Prepare presentation', 'Print the labels',
    'Rehearse presentation', 'Renew insurance', 'Renew permit', 'Send invitations', 'Send photos to guests',
    'Stack the boxes', 'Write the first issue',
  ]);
});

test('reads archived priority before dates and leaves priority-shaped description text intact', () => {
  const closed = parseRecord('x (A) 2026-12-12 2026-12-10 Call the venue');
  assert.equal(closed.priority, 'A');
  assert.equal(closed.closureDate, '2026-12-12');
  assert.equal(closed.creationDate, '2026-12-10');
  assert.equal(closed.description, 'Call the venue');
  assert.equal(parseRecord('x (A) Return the library books').priority, 'A');
  const singleDate = parseRecord('x (A) 2026-12-12 Return the library books');
  assert.equal(singleDate.closureDate, '2026-12-12');
  assert.equal(singleDate.creationDate, undefined);
  const plain = parseRecord('x 2026-12-11 2026-12-10 (B) Call Maria');
  assert.equal(plain.priority, undefined);
  assert.equal(plain.description, '(B) Call Maria');
  const invalid = parseRecord('x (A) 2027-02-30 2027-02-10 Call the venue');
  assert.equal(invalid.closureDate, undefined);
  assert.equal(invalid.creationDate, '2027-02-10');
  assert.deepEqual(invalid.invalidLeadingDates, { closureDate: '2027-02-30' });
  assert.equal(invalid.description, 'Call the venue');
});

test('archives and restores a prioritized action while clearing a stale cancellation', () => {
  const base = {
    ...emptyCollection(),
    'todo.txt': '\uFEFF(A) 2026-12-10 Call the venue id:t12 status:cancelled\r\n\r\nUnrelated  line color:blue\r\n',
  };
  const [action] = readRecords(base);
  const { collection } = closeRecordChange(base, action, { outcome: 'completed', date: '2026-12-12' });
  assert.equal(collection['todo.txt'], '\uFEFF\r\nUnrelated  line color:blue\r\n');
  const [archived] = readRecords(collection).filter(({ file }) => file === 'done.txt');
  assert.equal(archived.raw, 'x (A) 2026-12-12 2026-12-10 Call the venue id:t12');
  assert.equal(archived.record.status, 'completed');
  const restored = restoreRecord(collection, archived);
  assert.match(restored['todo.txt'], /\(A\) 2026-12-10 Call the venue id:t12\r\n/u);
});

test('archives and restores a waiting record with its origin and malformed creation date intact', () => {
  const original = '(B) 2027-02-30 Receive quote id:w3 status:cancelled';
  const base = { ...emptyCollection(), 'waitingfor.txt': original };
  const [waiting] = readRecords(base);
  assert.equal(waiting.record.status, 'open');
  assert.deepEqual(waiting.record.metadata.find(({ key }) => key === 'status'), { key: 'status', value: 'cancelled' });
  const { collection } = closeRecordChange(base, waiting, { outcome: 'completed', date: '2027-03-01' });
  const [archived] = readRecords(collection);
  assert.equal(archived.raw, 'x (B) 2027-03-01 2027-02-30 Receive quote id:w3 from:waitingfor');
  assert.equal(archived.record.creationDate, undefined);
  assert.deepEqual(archived.record.invalidLeadingDates, { creationDate: '2027-02-30' });
  const restored = restoreRecord(collection, archived);
  assert.equal(restored['waitingfor.txt'], '(B) 2027-02-30 Receive quote id:w3');
  assert.equal(restored['done.txt'], '');
});

test('requires a list prefix for new IDs and reserves IDs still referenced in the collection', () => {
  const base = {
    ...emptyCollection(),
    'todo.txt': 'Hang the shelves after:t40',
    'projects.txt': 'Plan the move +move area:h8',
    'done.txt': 'x Get a quote id:t41\nx Receive signed approval id:w7',
  };
  assert.throws(() => saveRecord(base, { destination: 'todo.txt', raw: 'Unrelated action id:t40' }), /unique|already|refer/i);
  assert.throws(() => saveRecord(base, { destination: 'todo.txt', raw: 'Unrelated action id:t41' }), /unique|already/i);
  assert.throws(() => saveRecord(base, { destination: 'todo.txt', raw: 'Unrelated action id:T7' }), /prefix|valid/i);
  assert.throws(() => saveRecord(base, { destination: 'inbox.txt', raw: 'Unclear item id:t7' }), /prefix|list/i);
  assert.throws(() => saveRecord(base, { destination: 'horizons.txt', raw: 'Look after the house h:2 id:h8' }), /unique|already|refer/i);
  assert.throws(() => saveRecord(base, { source: readRecords(base).find(({ file }) => file === 'todo.txt'),
    destination: 'todo.txt', raw: 'Hang the shelves after:t40 id:t40' }), /still refers to/i);
  const saved = saveRecord(base, { destination: 'todo.txt', raw: 'Unrelated action id:t7' });
  assert.match(saved['todo.txt'], /Unrelated action id:t7/u);
});

test('generates IDs only in assignment lists and compares complete IDs', (t) => {
  let draw = 7;
  t.mock.method(crypto, 'getRandomValues', (values) => values.fill(draw++));
  const taken = (id) => id === 't7' || id === 'p9';
  assert.equal(newRecordId(taken, 'todo.txt'), 't8');
  assert.equal(newRecordId(taken, 'projects.txt'), 'p10');
  assert.equal(newRecordId(taken, 'waitingfor.txt'), 'w11');
  assert.equal(newRecordId(taken, 'horizons.txt'), 'h12');
  for (const file of ['inbox.txt', 'somedaymaybe.txt', 'ticklers.txt', 'reference.txt', 'done.txt']) {
    assert.throws(() => newRecordId(taken, file), /cannot assign/i);
  }
});

test('allocates a link target without taking the new record ID or an archived reference', (t) => {
  let draw = 7;
  t.mock.method(crypto, 'getRandomValues', (values) => values.fill(draw++));
  const base = { ...emptyCollection(), 'todo.txt': 'Locate the manual', 'done.txt': 'x Prior task after:t7' };
  const target = readRecords(base).find(({ file }) => file === 'todo.txt');
  const saved = saveRecord(base, { destination: 'todo.txt', raw: 'Install the router id:t8', links: { after: [target] } });
  assert.match(saved['todo.txt'], /Locate the manual id:t9\nInstall the router id:t8 after:t9/u);
  assert.equal(saved['done.txt'], base['done.txt']);
});

test('requires one unique ID and allows explicit repair of imported duplicates', () => {
  const base = { ...emptyCollection(), 'todo.txt': 'First id:t7\nSecond id:t7\nThird id:t8 id:t9\n' };
  const [, second, third] = readRecords(base);
  assert.throws(() => saveRecord(base, { destination: 'todo.txt', raw: 'Fourth id:t7' }), /unique/i);
  assert.throws(() => saveRecord(base, { destination: 'todo.txt', raw: 'Fourth id:t10 id:t11' }), /unique/i);
  const repaired = saveRecord(base, { source: second, destination: 'todo.txt', raw: 'Second id:t10' });
  const repairedAgain = saveRecord(repaired, { source: third, destination: 'todo.txt', raw: 'Third id:t9' });
  assert.equal(repairedAgain['todo.txt'], 'First id:t7\nSecond id:t10\nThird id:t9\n');
});

test('a successfully closed waiting item can satisfy a prerequisite before archiving', () => {
  const collection = {
    ...emptyCollection(),
    'todo.txt': 'Send the order after:w7',
    'waitingfor.txt': 'x Receive signed approval id:w7',
  };
  assert.deepEqual(actionViews(readRecords(collection), '2026-12-10').next.map(({ record }) => record.description), ['Send the order']);
});

test('leaves a duplicate project tag unresolved without hiding otherwise available actions', () => {
  const collection = {
    ...emptyCollection(),
    'todo.txt': 'Ask for a quote +house\nWait first id:t1',
    'projects.txt': 'Paint the living room +house after:t1\nFix the tap +house',
  };
  const action = actionViews(readRecords(collection), '2026-12-10').next[0];
  assert.equal(action.record.description, 'Ask for a quote');
  assert.match(action.warning, /Multiple active projects/u);
  assert.throws(() => saveRecord(collection, { destination: 'todo.txt', raw: 'Action +a +b' }), /one project/u);
});

test('preserves unresolved project tags while applying confirmed membership changes', () => {
  const collection = {
    ...emptyCollection(),
    'projects.txt': 'Kitchen +kitchen id:p1\nGarden +garden',
    'todo.txt': 'Visit showroom +kitchen\nShared choice +kitchen +garden after:p1',
    'waitingfor.txt': 'Confirm delivery +kitchen\nShared quote +kitchen +garden',
    'done.txt': 'x Historical task +kitchen',
  };
  const source = readRecords(collection).find(({ file }) => file === 'projects.txt');

  const renamed = saveRecord(collection, { source, destination: 'projects.txt', raw: 'Kitchen +remodel id:p1' });
  assert.equal(renamed['todo.txt'], 'Visit showroom +remodel\nShared choice +kitchen +garden after:p1');
  assert.equal(renamed['waitingfor.txt'], 'Confirm delivery +remodel\nShared quote +remodel +garden');
  assert.equal(renamed['done.txt'], collection['done.txt']);

  const deferred = saveRecord(collection, { source, destination: 'somedaymaybe.txt', raw: source.raw });
  assert.equal(deferred['somedaymaybe.txt'], source.raw);
  assert.equal(deferred['todo.txt'], collection['todo.txt']);
  assert.equal(deferred['waitingfor.txt'], collection['waitingfor.txt']);

  const { collection: closed } = closeRecordChange(collection, source,
    { outcome: 'completed', cancelExclusive: true, date: '2026-12-10' });
  assert.equal(closed['todo.txt'], 'Shared choice +kitchen +garden after:p1');
  assert.equal(closed['waitingfor.txt'], 'Shared quote +kitchen +garden');
  assert.match(closed['done.txt'], /Confirm delivery \+kitchen status:cancelled from:waitingfor/u);

  assert.deepEqual(deletionImpact(collection, source), { prerequisites: 1, children: 0, projectLinks: 3 });
  const removed = deleteRecord(collection, source, true);
  assert.equal(removed['todo.txt'], 'Visit showroom\nShared choice +kitchen +garden');
  assert.equal(removed['waitingfor.txt'], 'Confirm delivery\nShared quote +garden');
  assert.equal(removed['done.txt'], collection['done.txt']);
});

test('resolves only eligible horizon links and treats horizon fields in Actions as text', () => {
  const collection = {
    ...emptyCollection(),
    'todo.txt': 'Stretch @home h:1',
    'projects.txt': 'Plan the move +move area:h7\nReview plans +plans area:h9',
    'horizons.txt': 'Look after the house id:h7 parent:h9 h:2\nHome for the future id:h9 h:5\nAmbiguous level id:h2 h:2 h:3',
  };
  const records = readRecords(collection);
  const [action, project, other, area, vision, ambiguous] = records;
  assert.equal(action.record.description, 'Stretch h:1');
  assert.equal(draftRecordLine(action.raw, 'Stretch again h:1', {}, undefined, action.file), 'Stretch @home again h:1');
  assert.equal(horizonLinks(records, project).area?.raw, area.raw);
  assert.equal(horizonLinks(records, other).area, undefined);
  assert.equal(horizonLinks(records, area).parent?.raw, vision.raw);
  assert.equal(horizonLinks(records, ambiguous).level, undefined);
  assert.throws(() => saveRecord(collection, { destination: 'projects.txt', raw: 'Outcome +new area:h9' }), /area of focus/i);
});

test('keeps unresolved horizon references and validates only eligible new links', () => {
  const collection = {
    ...emptyCollection(),
    'projects.txt': 'Duplicate target +one area:h10\nMissing target +two area:h20',
    'horizons.txt': 'Duplicate area id:h10 h:2\nOther area id:h10 h:2\nArea id:h11 h:2\nVision id:h12 h:5\nInvalid level id:h13 h:7',
  };
  const records = readRecords(collection);
  const [duplicate, missing] = records;
  const invalid = records.find(({ record }) => record.description === 'Invalid level');
  assert.equal(horizonLinks(records, duplicate).area, undefined);
  assert.equal(horizonLinks(records, missing).area, undefined);
  assert.equal(horizonLinks(records, invalid).level, undefined);
  const edited = saveRecord(collection, { source: duplicate, destination: 'projects.txt', raw: 'Renamed +one area:h10' });
  assert.equal(edited['projects.txt'], 'Renamed +one area:h10\nMissing target +two area:h20');
  assert.throws(() => saveRecord(collection, { destination: 'todo.txt', raw: 'Action area:h11' }), /fields that Actions does not support/u);
  assert.throws(() => saveRecord(collection, { destination: 'horizons.txt', raw: 'Outcome h:4 parent:h11' }), /higher horizon/i);
  const linked = saveRecord(collection, { destination: 'horizons.txt', raw: 'Outcome h:4 parent:h12' });
  const updated = readRecords(linked);
  assert.equal(horizonLinks(updated, updated.find(({ record }) => record.description === 'Outcome')).parent?.record.description, 'Vision');
});

test('preserves malformed relationship values without activating matching legacy IDs', () => {
  const collection = {
    ...emptyCollection(),
    'todo.txt': 'Old parent id:abc\nUnlinked child parent:abc\nMoved parent id:w3\nLinked child parent:w3',
    'projects.txt': 'Plan the move +move area:oldarea\nReview plans +plans area:w4',
    'horizons.txt': 'Home id:oldarea parent:oldvision h:2\nOld vision id:oldvision h:5\nTravel id:w4 h:2',
    'done.txt': 'x Archived child parent:abc',
  };
  const rows = readRecords(collection);
  const find = (title) => rows.find(({ record }) => record.description === title);
  const views = actionViews(rows, '2026-12-10');
  const child = views.all.find(({ record }) => record.description === 'Unlinked child');
  assert.equal(child.raw, 'Unlinked child parent:abc');
  assert.equal(child.parent, undefined);
  assert.equal(child.warning, 'Invalid parent ID: abc');
  assert.ok(views.next.some(({ record }) => record.description === 'Old parent'));
  assert.equal(closureImpact(collection, find('Old parent')).descendants, 0);
  const closed = closeRecordChange(collection, find('Old parent'), { outcome: 'completed', date: '2026-12-10' });
  assert.match(closed.collection['todo.txt'], /Unlinked child parent:abc/u);
  assert.equal(views.all.find(({ record }) => record.description === 'Linked child').parent?.title, 'Moved parent');
  assert.equal(views.all.find(({ record }) => record.description === 'Moved parent').reason, 'Open subtasks');
  assert.equal(find('Plan the move').record.relationshipWarning, 'Invalid area ID: oldarea');
  assert.equal(horizonLinks(rows, find('Plan the move')).area, undefined);
  assert.equal(horizonLinks(rows, find('Review plans')).area?.raw, 'Travel id:w4 h:2');
  assert.equal(find('Home').record.relationshipWarning, 'Invalid parent ID: oldvision');
  assert.equal(horizonLinks(rows, find('Home')).parent, undefined);
  assert.throws(() => saveRecord(collection, { destination: 'todo.txt', raw: 'Another child parent:abc' }), /valid record ID/i);
  assert.throws(() => saveRecord(collection, { destination: 'projects.txt', raw: 'Another project +other area:oldarea' }), /valid record ID/i);
  const afterDelete = deleteRecord(collection, find('Old parent'));
  assert.match(afterDelete['todo.txt'], /Unlinked child parent:abc/u);
  const restored = restoreRecord(collection, find('Archived child'));
  assert.match(restored['todo.txt'], /Archived child parent:abc/u);
});

test('repeats a subtask as a single action with the selected recurrence and project', () => {
  const base = {
    ...emptyCollection(),
    'todo.txt': 'Parent id:t1\n(A) Water herbs +home +garden parent:t1 id:t2 est:5m url:https://example.org rec:2d rec:1w',
  };
  const [, subtask] = readRecords(base);
  const options = { outcome: 'completed', date: '2026-12-10' };
  assert.deepEqual(closureImpact(base, subtask, options.date).recurrenceChoices, {
    rules: [{ value: '2d', warning: undefined }, { value: '1w', warning: undefined }],
    chooseRule: true, projects: ['home', 'garden'],
  });
  assert.throws(() => closeRecordChange(base, subtask, options), /choose.*repeat/iu);
  assert.throws(() => closeRecordChange(base, subtask, { ...options, recurrence: { rule: '2d' } }), /choose.*project/iu);
  const next = closeRecordChange(base, subtask, { ...options, recurrence: { rule: '2d', project: 'garden' } });
  assert.deepEqual(next.proof?.next, [
    '(A) 2026-12-10 Water herbs +garden parent:t1 est:5m url:https://example.org rec:2d t:2026-12-12',
  ]);
  assert.match(next.collection['done.txt'], /id:t2.*rec:2d rec:1w/u);
  assert.equal(closeRecordChange(base, subtask, { ...options, recurrence: { rule: null } }).proof, undefined);
});

test('repeating a parent creates one new action after its closed subtasks', () => {
  const base = {
    ...emptyCollection(),
    'todo.txt': 'Weekly check id:t1 rec:1w',
    'done.txt': 'x 2026-12-09 Inspect supplies parent:t1',
  };
  const [parent] = readRecords(base);
  const next = closeRecordChange(base, parent, { outcome: 'completed', date: '2026-12-10' });
  assert.deepEqual(next.proof?.next, ['2026-12-10 Weekly check rec:1w t:2026-12-17']);
  assert.match(next.collection['done.txt'], /Inspect supplies parent:t1/u);
});

test('distinguishes confirmed missing prerequisites from unreadable lists', () => {
  const collection = { ...emptyCollection(), 'todo.txt': 'Send the order after:w7' };
  const [action] = readRecords(collection);
  assert.equal(actionViews([action], '2026-12-10').next.length, 1);
  const unconfirmedLists = ['done.txt'];
  const [blocked] = actionViews([action], '2026-12-10', { unconfirmedLists }).all;
  assert.match(blocked.reason, /Unconfirmed prerequisite: w7/u);
  assert.deepEqual(blocked.missingPrerequisites, []);
  assert.throws(() => closeRecordChange(collection, action, { outcome: 'completed', date: '2026-12-10', unconfirmedLists }),
    /Unconfirmed prerequisite: w7/u);
});

test('blocks dependency cycles through children and projects, and treats repeated IDs as ambiguous', () => {
  const collection = {
    ...emptyCollection(),
    'todo.txt': 'Parent id:t1\nChild id:t2 parent:t1 after:t1\nLinked action +house id:t3\n' +
      'Repeated identity id:t4 id:t5\nDepends on repeat after:t5\n' +
      'Repeated conditions after:t8 after:t9\nDelete this id:t8\nRetain links  after:t8,t9 after:t7\n',
    'projects.txt': 'House prepared +house after:t3',
    'done.txt': 'x Cancelled id:t9 status:cancelled',
  };
  const records = readRecords(collection);
  const reason = Object.fromEntries(actionViews(records, '2026-12-10').all.map(({ record, reason }) => [record.description, reason]));
  for (const title of ['Parent', 'Child', 'Linked action']) assert.equal(reason[title], 'Circular dependency');
  assert.equal(reason['Repeated identity'], 'Multiple IDs on this record');
  assert.equal(reason['Depends on repeat'], 'Ambiguous prerequisite ID: t5');
  const target = records.find(({ record }) => record.description === 'Delete this');
  const removed = deleteRecord(collection, target, true);
  assert.match(removed['todo.txt'], /Retain links  after:t9 after:t7/u);
  const repeated = actionViews(readRecords(removed), '2026-12-10').all.find(({ record }) => record.description === 'Repeated conditions');
  assert.equal(repeated.reason, 'Cancelled prerequisite: “Cancelled” (in Archive)');
});

test('activates only dated open ticklers and keeps their ID and creation date', () => {
  const collection = {
    ...emptyCollection(),
    'ticklers.txt': '2026-12-01 Check passport id:t9 t:2026-12-08\nNo date\nInvalid t:2026-02-30\nRepeated t:2026-12-01 t:2026-12-08\nx Closed reminder t:2026-12-08\n',
  };
  const result = activateTicklers(collection, '2026-12-10');
  assert.equal(result.collection['inbox.txt'], '2026-12-01 Check passport id:t9');
  assert.equal(result.collection['ticklers.txt'], 'No date\nInvalid t:2026-02-30\nRepeated t:2026-12-01 t:2026-12-08\nx Closed reminder t:2026-12-08\n');
});

test('lets an already overdue action become available on its start date', () => {
  const records = readRecords({
    ...emptyCollection(), 'todo.txt': 'Renew insurance t:2027-01-15 due:2027-01-10',
  });
  assert.equal(actionViews(records, '2027-01-14').next.length, 0);
  const [action] = actionViews(records, '2027-01-15').next;
  assert.equal(recordDueDate(action), '2027-01-10');
});

test('recognizes scheduled Weekly Reviews with protocol and legacy IDs and retains their recurrence', () => {
  for (const id of ['t123456789', 'abc123']) {
    const collection = {
      ...emptyCollection(),
      'todo.txt': `Weekly Review t:2026-12-11 due:2026-12-11 rec:+1w id:${id} file:checklists/review.txt plaindo-weekly:reset`,
    };
    const [row] = readRecords(collection);
    assert.equal(weeklyReview(row).run, id);
    const { collection: completed } = closeRecordChange(collection, row, { outcome: 'completed', date: '2026-12-28' });
    const next = weeklyReview(readRecords(completed).find(({ file }) => file === 'todo.txt'));
    assert.equal(next.date, '2027-01-01');
    assert.match(next.id, /^t[0-9]+$/u);
    assert.notEqual(next.id, id);
  }
});

test('preserves the start-to-deadline interval on a strict month-end repeat', () => {
  const collection = { ...emptyCollection(), 'todo.txt': 'Renew permit t:2027-01-24 due:2027-01-31 rec:+1m' };
  const [action] = readRecords(collection);
  const { proof } = closeRecordChange(collection, action, { outcome: 'completed', date: '2027-01-30' });
  assert.deepEqual(proof?.next, ['2027-01-30 Renew permit t:2027-02-21 due:2027-02-28 rec:+1m']);
});
