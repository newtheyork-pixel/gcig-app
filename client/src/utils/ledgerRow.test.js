import test from 'node:test';
import assert from 'node:assert/strict';
import { heldByTicker, rowHolding } from './ledgerRow.js';

const holdings = [
  { ticker: 'INTU', shares: 1 },
  { ticker: 'voo', shares: 2 },
  { ticker: 'CASH', isCash: true },
  { shares: 3 },
  null,
];

test('only real positions are indexed, by upper-case ticker', () => {
  const held = heldByTicker(holdings);
  assert.deepEqual([...held.keys()], ['INTU', 'VOO']);
  assert.equal(heldByTicker(undefined).size, 0);
});

test('a row opens the position it names, if the fund still holds it', () => {
  const held = heldByTicker(holdings);
  assert.equal(rowHolding({ ticker: 'INTU' }, held), holdings[0]);
  assert.equal(rowHolding({ ticker: 'Voo' }, held), holdings[1]);
});

test('a sold-out name, a cash line and a row with no ticker open nothing', () => {
  const held = heldByTicker(holdings);
  assert.equal(rowHolding({ ticker: 'HD' }, held), null);
  assert.equal(rowHolding({ ticker: 'CASH' }, held), null);
  assert.equal(rowHolding({ ticker: null }, held), null);
  assert.equal(rowHolding(undefined, held), null);
  assert.equal(rowHolding({ ticker: 'INTU' }, undefined), null);
});
