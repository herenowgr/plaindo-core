// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyCollection, parseRecord, saveRecord } from '@plaindo/gtdtxt-core';
import { newCalendarEvent } from '@plaindo/dav-core/calendar';
import { eventDraftForRecord, transferableRecord } from '@plaindo/gtdtxt-dav';

test('a saved GTD.txt record can produce a calendar event through the public packages', () => {
  const raw = 'Walk the dog id:walk due:2026-03-30';
  const collection = saveRecord(emptyCollection(), { destination: 'todo.txt', raw });
  const item = transferableRecord(collection, { file: 'todo.txt', raw });
  const draft = eventDraftForRecord(item, '2026-03-31', 'https://calendar.example.test/dav/');
  const event = newCalendarEvent(draft, 'walk');
  assert.equal(draft.date, '2026-03-30');
  assert.equal(draft.title, 'Walk the dog');
  assert.match(event, /SUMMARY:Walk the dog/u);
  assert.equal(parseRecord(collection['todo.txt']).description, draft.title);
});
