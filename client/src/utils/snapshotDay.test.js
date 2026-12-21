import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotDay, dayKey } from './snapshotDay.js';

test('a stored UTC-midnight date reads as that calendar day', () => {
  const d = snapshotDay('2026-12-21T00:00:00.000Z');
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(), 11);
  assert.equal(d.getDate(), 21);
  assert.equal(d.getHours(), 12);
  assert.equal(d.getDay(), 1); // a Monday, in any time zone
  assert.equal(dayKey(d), '2026-12-21');
});

test('a plain date string works the same way', () => {
  assert.equal(dayKey(snapshotDay('2026-01-29')), '2026-01-29');
});

test('two days compare in calendar order', () => {
  assert.ok(snapshotDay('2026-12-18') < snapshotDay('2026-12-21'));
  assert.equal(+snapshotDay('2026-01-29'), +snapshotDay('2026-01-29T00:00:00Z'));
});
