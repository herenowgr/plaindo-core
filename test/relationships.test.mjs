// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { saveRecord } from '@plaindo/gtdtxt-core/editor';
import { emptyCollection, readRecords } from '@plaindo/gtdtxt-core';
import { actionViews, projectDetails } from '@plaindo/gtdtxt-core';
import { metadataValues } from '@plaindo/gtdtxt-core';

const today = '2026-12-11';

test('assigns IDs on demand and keeps a nested subtask tied to both prerequisites', () => {
  const base = {
    ...emptyCollection(),
    'todo.txt': 'Parent  +home \r\nCollect tools\nUnrelated  line\n',
    'projects.txt': 'Permit approved +permit\n',
  };
  const [parent, action, , project] = readRecords(base);
  const saved = saveRecord(base, {
    destination: 'todo.txt',
    raw: 'Install shelves',
    links: { parent, after: [action, project] },
  });
  const records = readRecords(saved);
  const [savedParent, prerequisite, unchanged, child, savedProject] = records;
  const [parentId] = metadataValues(savedParent, 'id');
  const [actionId] = metadataValues(prerequisite, 'id');
  const [projectId] = metadataValues(savedProject, 'id');
  assert.equal(new Set([parentId, actionId, projectId]).size, 3);
  assert.ok(parentId && actionId && projectId);
  assert.match(saved['todo.txt'], /^Parent  \+home id:t[0-9]+ \r\n/u);
  assert.match(projectId, /^p[0-9]+$/u);
  assert.equal(unchanged.raw, 'Unrelated  line');
  assert.deepEqual(metadataValues(child, 'parent'), [parentId]);
  assert.deepEqual(metadataValues(child, 'after'), [`${actionId},${projectId}`]);
  assert.equal(metadataValues(child, 'id').length, 0);
  assert.equal(actionViews(records, today).all.find((row) => row.raw === child.raw).reason, 'Blocked by “Collect tools”');
  const grandchild = saveRecord(saved, { destination: 'todo.txt', raw: 'Measure wall', links: { parent: child } });
  const grandson = actionViews(readRecords(grandchild), today).all.find((row) => row.record.description === 'Measure wall');
  assert.equal(grandson.reason, 'Blocked by “Collect tools”');
});

test('rejects proposed deadlocks and stale related items without allocating IDs in the source collection', () => {
  const base = { ...emptyCollection(), 'todo.txt': 'Parent\nOther\n' };
  const [parent, other] = readRecords(base);
  assert.throws(() => saveRecord(base, {
    destination: 'todo.txt', raw: 'Child', links: { parent, after: [parent] },
  }), /cycle/);
  assert.throws(() => saveRecord(base, {
    destination: 'todo.txt', raw: 'Child', links: { after: [{ ...other, raw: 'Changed' }] },
  }), /related item has changed/);
  assert.equal(base['todo.txt'], 'Parent\nOther\n');
});

test('reports imported duplicate IDs, missing prerequisites, cycles and moved prerequisites', () => {
  const collection = {
    ...emptyCollection(),
    'todo.txt': [
      'Duplicate one id:t1', 'Duplicate two id:t1', 'Depends on duplicate after:t1',
      'Missing after:t2', 'A id:t3 after:t4', 'B id:t4 after:t3',
      'Moved prerequisite after:w1', 'Orphan parent:t5',
      'Loop parent id:t6 parent:t7', 'Loop child id:t7 parent:t6',
      'Done prerequisite after:p1', 'Cancelled prerequisite after:t8',
    ].join('\n'),
    'waitingfor.txt': 'Waiting item id:w1',
    'done.txt': 'x Completed id:p1 from:projects\nx Cancelled item id:t8 status:cancelled',
  };
  const views = actionViews(readRecords(collection), today);
  const reasons = Object.fromEntries(views.all.map((row) => [row.record.description, row.reason]));
  assert.equal(reasons['Duplicate one'], 'Duplicate ID: t1');
  assert.equal(reasons['Duplicate two'], 'Duplicate ID: t1');
  assert.equal(reasons['Depends on duplicate'], 'Ambiguous prerequisite ID: t1');
  assert.equal(reasons.Missing, undefined);
  assert.equal(views.all.find((row) => row.record.description === 'Missing').warning, 'Prerequisite no longer exists: t2');
  assert.equal(reasons.A, 'Circular dependency');
  assert.equal(reasons.B, 'Circular dependency');
  // BF-05: a missing parent is a warning; the subtask stays available.
  assert.equal(reasons.Orphan, undefined);
  assert.equal(views.all.find((row) => row.record.description === 'Orphan').warning, 'Parent action not open: t5');
  assert.equal(reasons['Loop parent'], 'Circular parent relationship');
  assert.equal(reasons['Moved prerequisite'], 'Blocked by “Waiting item” (in Waiting For)');
  assert.equal(reasons['Cancelled prerequisite'], 'Cancelled prerequisite: “Cancelled item” (in Archive)');
  assert.deepEqual(views.next.map((row) => row.record.description), ['Missing', 'Orphan', 'Done prerequisite']);
});

test('groups resolved project actions and waiting items, including inherited project blockage', () => {
  const collection = {
    ...emptyCollection(),
    'todo.txt': [
      'Shared action +garden +house', 'Garden action +garden', 'Future action +house t:2026-12-15',
      'Permit opener +permit id:t1', 'Child parent:t1', 'Pending step id:t2',
    ].join('\n'),
    'projects.txt': 'Garden +garden\nHouse +house\nPermit +permit after:t2\nEmpty project +empty',
    'waitingfor.txt': 'Quote +garden +house',
  };
  const records = readRecords(collection);
  const views = actionViews(records, today);
  const details = (title) => projectDetails(records.find((row) => row.record.description === title), records, views);
  assert.equal(details('Garden').available[0].record.description, 'Garden action');
  assert.equal(details('House').available.length, 0);
  assert.equal(views.next.find((row) => row.record.description === 'Shared action').warning, 'Multiple project tags on this action');
  assert.equal(details('House').blocked[0].reason, 'Starts 2026-12-15');
  assert.equal(details('House').waiting[0].record.description, 'Quote');
  assert.equal(details('House').needsAttention, false);
  assert.equal(details('Empty project').needsAttention, true);
  assert.equal(details('Permit').reason, 'Blocked by “Pending step” (in Actions)');
  assert.match(views.all.find((row) => row.record.description === 'Child').reason, /Blocked project: \+permit/u);
});
