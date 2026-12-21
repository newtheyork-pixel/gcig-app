/**
 * Which inbound letters on a thread still need reading.
 *
 * The sweep re-reads every thread on every tick. An inbound letter the
 * ledger already holds got its row the day it landed, so reading it
 * again costs a model call whose answer the unique gmailMessageId
 * constraint then throws away. With the local box off that call goes to
 * a paid provider, once per old reply, every ten minutes. A row that
 * landed with no verdict is filled by the triage backfill, not here.
 *
 * So the sweep asks the ledger first. The constraint stays the real
 * guard against a double row: two ticks racing can both pass this check
 * and one create still fails with P2002, as before.
 */

// The inbound Gmail ids on a thread, once each. Our own letters are left
// out: they never go to the model.
export function inboundIds(msgs) {
  const ids = new Set();
  for (const m of msgs || []) {
    if (m && !m.isFromUs && m.gmailMessageId) ids.add(m.gmailMessageId);
  }
  return [...ids];
}

// True when the ledger already holds this letter. A letter with no id
// cannot be matched, so it is treated as new and takes the old path.
export function alreadyRecorded(message, known) {
  if (!message?.gmailMessageId || !known) return false;
  return known.has(message.gmailMessageId);
}

// One read per thread. A failed lookup returns an empty set, which sends
// every letter down the old path: slower, never wrong.
export async function recordedIds(prisma, msgs) {
  const ids = inboundIds(msgs);
  if (!ids.length) return new Set();
  try {
    const rows = await prisma.outreachMessage.findMany({
      where: { gmailMessageId: { in: ids } },
      select: { gmailMessageId: true },
    });
    return new Set(rows.map((r) => r.gmailMessageId));
  } catch {
    return new Set();
  }
}
