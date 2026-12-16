import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mergeSales, getSalesForTicker } from './positionSales.js';

const row = (id, shares, executedAt, extra = {}) => ({
  id,
  shares,
  pricePerShare: 50,
  realizedPnl: 10,
  tradeRequestId: null,
  executedAt,
  ...extra,
});
const approval = (id, executedAt, lines, extra = {}) => ({
  id,
  executedAt,
  fillRecord: lines,
  items: [],
  ...extra,
});
const sell = (ticker, shares, pricePerShare = 51) => ({ kind: 'Sell', ticker, shares, pricePerShare });

test('a record-only sale the ledger never had is listed at its fill price', () => {
  const sales = mergeSales({
    ticker: 'abc',
    ledger: [],
    approvals: [approval(3, '2026-03-02', [sell('ABC', 7, 12.5), sell('XYZ', 9), { ...sell('ABC', 2), kind: 'Buy' }])],
  });
  assert.equal(sales.length, 1);
  assert.equal(sales[0].shares, 7);
  assert.equal(sales[0].pricePerShare, 12.5);
  assert.equal(sales[0].realizedPnl, null);
  assert.equal(sales[0].approvalId, 3);
});

test('a record-only sale already booked in the ledger is listed once', () => {
  const sales = mergeSales({
    ticker: 'ABC',
    ledger: [row(1, 7, '2026-02-01')],
    approvals: [approval(3, '2026-03-02', [sell('ABC', 7)])],
  });
  assert.deepEqual(sales.map((s) => s.key), ['ledger-1']);
  assert.equal(sales[0].realizedPnl, 10);
});

test('one ledger row covers one approval, so two equal sales stay two', () => {
  const sales = mergeSales({
    ticker: 'ABC',
    ledger: [row(1, 7, '2026-02-01')],
    approvals: [approval(3, '2026-03-02', [sell('ABC', 7)]), approval(4, '2026-04-02', [sell('ABC', 7)])],
  });
  assert.deepEqual(sales.map((s) => s.key), ['approval-4-0', 'ledger-1']);
});

test('a later sale of the same size does not hide an earlier record-only one', () => {
  const sales = mergeSales({
    ticker: 'ABC',
    ledger: [row(1, 7, '2026-05-01')],
    approvals: [approval(3, '2026-03-02', [sell('ABC', 7)])],
  });
  assert.equal(sales.length, 2);
});

test('a sale settled by its own approval does not cover a different one', () => {
  const sales = mergeSales({
    ticker: 'ABC',
    ledger: [row(1, 7, '2026-02-01', { tradeRequestId: 2 })],
    approvals: [approval(3, '2026-03-02', [sell('ABC', 7)])],
  });
  assert.equal(sales.length, 2);
});

test('an approval with no fill record falls back to the lines that were sent', () => {
  const sales = mergeSales({
    ticker: 'ABC',
    ledger: [],
    approvals: [approval(3, '2026-03-02', null, { items: [sell('ABC', 7, 40)] })],
  });
  assert.equal(sales[0].pricePerShare, 40);
});

test('only filled record-only approvals are read', async () => {
  let where;
  const db = {
    transaction: { findMany: async () => [] },
    tradeRequest: {
      findMany: async (q) => {
        where = q.where;
        return [];
      },
    },
  };
  assert.deepEqual(await getSalesForTicker('abc', db), []);
  assert.equal(where.settlementMode, 'record-only');
  assert.deepEqual(where.executedAt, { not: null });
  assert.equal(where.items.some.ticker, 'ABC');
});

test('sales sit behind the same gate as the ledger they come from', () => {
  const routes = readFileSync(new URL('../routes/holdings.js', import.meta.url), 'utf8');
  assert.match(routes, /router\.get\('\/sales\/:ticker', requireRole\('PortfolioManager'\)/);
});
