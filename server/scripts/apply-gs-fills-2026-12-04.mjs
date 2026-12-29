#!/usr/bin/env node
// Book (or reprice) the Dec 4 2026 Goldman Sachs student-account fills.
//
// Deisha → Susan confirmation. Net amounts are what hit cash; avg price is
// what we store on the lot / ledger. Some lines may already be in the book
// at a quote-at-send price — those get corrected in place rather than
// double-booked.
//
// Dry-run by default. Needs DATABASE_URL (server/.env or the environment).
//
//   cd server && node scripts/apply-gs-fills-2026-12-04.mjs
//   cd server && node scripts/apply-gs-fills-2026-12-04.mjs --commit

import 'dotenv/config';
import prisma from '../src/db.js';
import {
  executeBulkTrades,
  getCashBalance,
  recomputeHoldingFromLots,
  TradeExecutionError,
} from '../src/services/tradeExecution.js';

const COMMIT = process.argv.includes('--commit');
const NOTE = 'GS fill 2026-12-04';

// Avg price from the broker table; net is what we want cash to move by.
// (Avg × shares can differ from net by a few cents of fees.)
const FILLS = [
  { side: 'Sell', ticker: 'VGT', shares: 104, pricePerShare: 106.45, netAmount: 11067.45 },
  { side: 'Sell', ticker: 'MLAB', shares: 54, pricePerShare: 139.4231, netAmount: 7527.07 },
  { side: 'Sell', ticker: 'QQQ', shares: 12, pricePerShare: 659.59, netAmount: 7914.55 },
  { side: 'Sell', ticker: 'ROBO', shares: 50, pricePerShare: 68.77, netAmount: 3436.92 },
  { side: 'Buy', ticker: 'UNH', shares: 11, pricePerShare: 354.09, netAmount: 3895.32 },
  { side: 'Buy', ticker: 'FTEC', shares: 10, pricePerShare: 253.94, netAmount: 2539.7 },
  { side: 'Buy', ticker: 'CIBR', shares: 33, pricePerShare: 101.73, netAmount: 3358.08 },
];

const META = {
  UNH: { name: 'UnitedHealth Group Inc', sector: 'Health Care' },
  FTEC: { name: 'Fidelity MSCI Information Technology Index ETF', sector: 'Information Technology' },
  CIBR: { name: 'First Trust NASDAQ Cybersecurity ETF', sector: 'Information Technology' },
};

function usd(n) {
  return `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function nearly(a, b, eps = 0.02) {
  return Math.abs(Number(a) - Number(b)) <= eps;
}

// Prefer a same-day-ish ledger row for this side/ticker/shares. Fall back to
// any matching open match so a fill booked yesterday under a rough quote
// still gets corrected.
async function findExisting(fill) {
  const kind = fill.side;
  const where = { kind, ticker: fill.ticker, shares: fill.shares };
  const recent = await prisma.transaction.findFirst({
    where: {
      ...where,
      executedAt: { gte: new Date('2026-12-01T00:00:00Z') },
    },
    orderBy: { executedAt: 'desc' },
  });
  if (recent) return recent;
  return prisma.transaction.findFirst({
    where,
    orderBy: { executedAt: 'desc' },
  });
}

async function correctExisting(txRow, fill) {
  const signedNet = fill.side === 'Buy' ? -Math.abs(fill.netAmount) : Math.abs(fill.netAmount);
  const oldPrice = txRow.pricePerShare;
  const oldCash = txRow.cashDelta;
  const priceOk = nearly(oldPrice, fill.pricePerShare, 0.00015);
  const cashOk = nearly(oldCash, signedNet, 0.02);
  if (priceOk && cashOk) {
    return { action: 'skip', reason: 'already at GS price/net' };
  }

  const data = {
    pricePerShare: fill.pricePerShare,
    cashDelta: signedNet,
    note: txRow.note?.includes('GS fill') ? txRow.note : NOTE,
  };
  if (fill.side === 'Sell' && txRow.realizedPnl != null) {
    // Same lots were relieved; only the proceeds change.
    data.realizedPnl = txRow.realizedPnl + (fill.pricePerShare - oldPrice) * fill.shares;
  }

  if (!COMMIT) {
    return {
      action: 'reprice',
      from: { price: oldPrice, cash: oldCash },
      to: { price: fill.pricePerShare, cash: signedNet },
    };
  }

  await prisma.$transaction(async (tx) => {
    await tx.transaction.update({ where: { id: txRow.id }, data });
    if (fill.side === 'Buy') {
      // The lot that this buy created — same share count, closest in time.
      const lot = await tx.holdingLot.findFirst({
        where: { ticker: fill.ticker, shares: fill.shares },
        orderBy: { buyDate: 'desc' },
      });
      if (lot && !nearly(lot.pricePerShare, fill.pricePerShare, 0.00015)) {
        await tx.holdingLot.update({
          where: { id: lot.id },
          data: { pricePerShare: fill.pricePerShare, note: lot.note || NOTE },
        });
        await recomputeHoldingFromLots(tx, fill.ticker, META[fill.ticker] || {});
      }
    }
  });

  return {
    action: 'repriced',
    from: { price: oldPrice, cash: oldCash },
    to: { price: fill.pricePerShare, cash: signedNet },
  };
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is not set. Put it in server/.env or the environment.');
    process.exit(1);
  }

  const cashBefore = await getCashBalance();
  console.error(`\nGS fills 2026-12-04 ${COMMIT ? '(COMMIT)' : '(dry run)'}`);
  console.error(`Cash now: ${usd(cashBefore)}\n`);

  const toApply = [];
  for (const fill of FILLS) {
    const existing = await findExisting(fill);
    if (existing) {
      const result = await correctExisting(existing, fill);
      console.error(
        `  ${fill.side.padEnd(4)} ${fill.ticker.padEnd(5)} ${String(fill.shares).padStart(4)} sh` +
          `  tx#${existing.id} → ${result.action}` +
          (result.from
            ? `  ${usd(result.from.price)}/${usd(result.from.cash)} → ${usd(result.to.price)}/${usd(result.to.cash)}`
            : result.reason
              ? `  (${result.reason})`
              : '')
      );
    } else {
      toApply.push(fill);
      console.error(
        `  ${fill.side.padEnd(4)} ${fill.ticker.padEnd(5)} ${String(fill.shares).padStart(4)} sh` +
          `  missing → will ${COMMIT ? 'book' : 'book (dry)'} @ ${usd(fill.pricePerShare)}`
      );
    }
  }

  if (toApply.length) {
    // Use avg price for settlement (lots + ledger); then patch cashDelta to
    // the broker net so fees land in cash without inventing fractional shares.
    const trades = toApply.map((f) => ({
      side: f.side,
      ticker: f.ticker,
      shares: f.shares,
      pricePerShare: f.pricePerShare,
    }));
    if (COMMIT) {
      try {
        const res = await executeBulkTrades({
          trades,
          actorName: 'GS fills 2026-12-04',
        });
        for (const fill of toApply) {
          const signedNet = fill.side === 'Buy' ? -Math.abs(fill.netAmount) : Math.abs(fill.netAmount);
          const avgCash = fill.side === 'Buy' ? -(fill.shares * fill.pricePerShare) : fill.shares * fill.pricePerShare;
          if (!nearly(avgCash, signedNet, 0.005)) {
            const row = await prisma.transaction.findFirst({
              where: {
                kind: fill.side,
                ticker: fill.ticker,
                shares: fill.shares,
                note: 'bulk import',
              },
              orderBy: { executedAt: 'desc' },
            });
            if (row) {
              await prisma.transaction.update({
                where: { id: row.id },
                data: { cashDelta: signedNet, note: NOTE },
              });
            }
          } else {
            const row = await prisma.transaction.findFirst({
              where: {
                kind: fill.side,
                ticker: fill.ticker,
                shares: fill.shares,
                note: 'bulk import',
              },
              orderBy: { executedAt: 'desc' },
            });
            if (row) {
              await prisma.transaction.update({
                where: { id: row.id },
                data: { note: NOTE },
              });
            }
          }
          const meta = META[fill.ticker];
          if (meta && fill.side === 'Buy') {
            await prisma.holding.update({
              where: { ticker: fill.ticker },
              data: { name: meta.name, sector: meta.sector },
            }).catch(() => {});
          }
        }
        console.error(`\nBooked ${res.count} new fill(s). Cash after bulk: ${usd(res.cashAfter)}`);
      } catch (err) {
        if (err instanceof TradeExecutionError) {
          console.error(`\nBulk apply refused: ${err.message}`);
          process.exit(2);
        }
        throw err;
      }
    } else {
      console.error(`\nWould book ${toApply.length} missing fill(s) via executeBulkTrades.`);
    }
  }

  const cashAfter = await getCashBalance();
  console.error(`\nCash ${COMMIT ? 'after' : '(unchanged in dry run)'}: ${usd(cashAfter)}`);
  if (!COMMIT) console.error('Dry run — nothing written. Re-run with --commit to apply.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
