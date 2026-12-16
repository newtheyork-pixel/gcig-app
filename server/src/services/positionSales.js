import prisma from '../db.js';

// Every sale of one position, from the two places a sale can be recorded.
//
// Most sales are Sell rows in the ledger. An approval stamped record-only
// is the exception: it keeps its broker fills on itself and writes nothing
// to the ledger. Sometimes the ledger already had the sale, booked by
// hand, and sometimes it never did. Reading the ledger alone loses the
// second kind. Adding the two together counts the first kind twice.

// The sell lines of an approval at the price they filled. Approvals
// stamped before fillRecord existed only have the lines that were sent.
function sellLines(approval, ticker) {
  const lines =
    Array.isArray(approval.fillRecord) && approval.fillRecord.length
      ? approval.fillRecord
      : approval.items || [];
  return lines.filter(
    (l) => l.kind === 'Sell' && String(l.ticker).toUpperCase() === ticker
  );
}

// Pure, so the matching can be tested without a database. A ledger row
// covers an approval line when the shares match and the row was booked
// before the stamp (record-only means "already in the book"). Each row
// covers one line at most, so two equal sales stay two sales.
export function mergeSales({ ticker, ledger, approvals }) {
  const t = String(ticker).toUpperCase();
  const at = (d) => new Date(d).getTime();
  const sales = ledger.map((r) => ({
    key: `ledger-${r.id}`,
    recordedAt: r.executedAt,
    shares: r.shares,
    pricePerShare: r.pricePerShare,
    realizedPnl: r.realizedPnl ?? null,
    approvalId: r.tradeRequestId ?? null,
  }));
  const open = ledger
    .filter((r) => r.tradeRequestId == null)
    .sort((a, b) => at(b.executedAt) - at(a.executedAt));

  const stamped = [...approvals].sort((a, b) => at(a.executedAt) - at(b.executedAt));
  for (const approval of stamped) {
    sellLines(approval, t).forEach((line, i) => {
      const match = open.findIndex(
        (r) => r.shares === line.shares && at(r.executedAt) <= at(approval.executedAt)
      );
      if (match !== -1) {
        open.splice(match, 1);
        return;
      }
      sales.push({
        key: `approval-${approval.id}-${i}`,
        recordedAt: approval.executedAt,
        shares: line.shares,
        pricePerShare: line.pricePerShare,
        // No lots were relieved for this sale, so there is no booked gain.
        realizedPnl: null,
        approvalId: approval.id,
      });
    });
  }
  return sales.sort((a, b) => at(b.recordedAt) - at(a.recordedAt));
}

export async function getSalesForTicker(ticker, db = prisma) {
  const t = String(ticker).toUpperCase();
  const [ledger, approvals] = await Promise.all([
    db.transaction.findMany({ where: { kind: 'Sell', ticker: t } }),
    db.tradeRequest.findMany({
      where: {
        settlementMode: 'record-only',
        executedAt: { not: null },
        items: { some: { kind: 'Sell', ticker: t } },
      },
      include: { items: { orderBy: { id: 'asc' } } },
    }),
  ]);
  return mergeSales({ ticker: t, ledger, approvals });
}
