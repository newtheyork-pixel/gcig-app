import test from 'node:test';
import assert from 'node:assert/strict';
import { ledgerRowEdit } from './ledgerEdit.js';

const now = new Date('2026-12-21T22:00:00Z');

test('a date is accepted and nothing else comes with it', () => {
  const r = ledgerRowEdit({ executedAt: '2026-06-10T20:00:00Z' }, now);
  assert.deepEqual(r, { data: { executedAt: new Date('2026-06-10T20:00:00Z') } });
});

test('money and trade fields are ignored, never written', () => {
  const r = ledgerRowEdit(
    { executedAt: '2026-06-10T20:00:00Z', cashDelta: 1, shares: 2, pricePerShare: 3, kind: 'Deposit', ticker: 'X' },
    now
  );
  assert.deepEqual(Object.keys(r.data), ['executedAt']);
});

test('a note is trimmed, capped, and can be cleared', () => {
  assert.deepEqual(ledgerRowEdit({ note: '  trade date corrected  ' }, now), { data: { note: 'trade date corrected' } });
  assert.deepEqual(ledgerRowEdit({ note: '' }, now), { data: { note: null } });
  assert.deepEqual(ledgerRowEdit({ note: null }, now), { data: { note: null } });
  assert.equal(ledgerRowEdit({ note: 'x'.repeat(900) }, now).data.note.length, 500);
});

test('bad dates are refused', () => {
  for (const executedAt of ['not a date', '', null, 0, 1765000000000, {}]) {
    assert.deepEqual(ledgerRowEdit({ executedAt }, now), { error: 'Invalid executedAt' });
  }
  assert.deepEqual(ledgerRowEdit({ executedAt: '2026-12-22T22:00:00Z' }, now), {
    error: 'executedAt cannot be in the future',
  });
  assert.deepEqual(ledgerRowEdit({ executedAt: '0026-06-10T20:00:00Z' }, now), {
    error: 'executedAt is too far in the past',
  });
});

test('an empty request is refused', () => {
  assert.deepEqual(ledgerRowEdit({}, now), { error: 'Send executedAt or note' });
  assert.deepEqual(ledgerRowEdit(undefined, now), { error: 'Send executedAt or note' });
  assert.deepEqual(ledgerRowEdit({ cashDelta: 5 }, now), { error: 'Send executedAt or note' });
});
