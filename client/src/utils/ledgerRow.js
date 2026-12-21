// Which position a cash ledger row can open.
//
// A trade row names a ticker. When the fund still holds that name, the row
// can open the position's own view (value, return, lots). A name that was
// sold out has no position to show, so its row stays plain text.

// ticker -> holding, for the positions the fund holds now.
export function heldByTicker(holdings) {
  const map = new Map();
  for (const h of holdings || []) {
    if (h && !h.isCash && h.ticker) map.set(String(h.ticker).toUpperCase(), h);
  }
  return map;
}

// The holding a ledger row points at, or null.
export function rowHolding(row, held) {
  if (!row?.ticker || !held) return null;
  return held.get(String(row.ticker).toUpperCase()) || null;
}
