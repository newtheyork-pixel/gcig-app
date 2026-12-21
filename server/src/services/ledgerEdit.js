// What a super-admin may correct on a cash ledger row after the fact: when
// it happened, and its note. The amount, shares, price, ticker and kind are
// settlement facts. Changing them would move cash or pull the ledger away
// from the lots, so they are not accepted here.
//
// Pure. Returns { data } to write, or { error } to send back.
const EARLIEST = Date.UTC(2020, 0, 1);

export function ledgerRowEdit(body, now = new Date()) {
  const { executedAt, note } = body || {};
  const data = {};
  if (executedAt !== undefined) {
    const when = typeof executedAt === 'string' && executedAt.trim() ? new Date(executedAt) : null;
    if (!when || Number.isNaN(when.getTime())) return { error: 'Invalid executedAt' };
    // A future-dated row would sit ahead of every balance read by date.
    if (when.getTime() > now.getTime() + 60_000) {
      return { error: 'executedAt cannot be in the future' };
    }
    // Catches a mistyped year such as 0026.
    if (when.getTime() < EARLIEST) return { error: 'executedAt is too far in the past' };
    data.executedAt = when;
  }
  if (note !== undefined) {
    const text = note == null ? '' : String(note).trim();
    data.note = text ? text.slice(0, 500) : null;
  }
  if (Object.keys(data).length === 0) return { error: 'Send executedAt or note' };
  return { data };
}
