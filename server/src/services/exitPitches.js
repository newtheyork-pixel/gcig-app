// Which pitches argued for selling a stock the club already held.
//
// A Pitch row does not say which way it argued, and every credit rule
// used to read "we hold this ticker" as "this pitch got it bought". A
// pod that presented the case for leaving a position was handed the
// position's whole return, beside the member who had pitched the buy.
//
// The vote opened around the meeting says which way the pitch went. A
// vote linked to the pitch settles it. Otherwise the closest vote on
// the same ticker within a week does. No vote nearby means a buy pitch,
// which is what every pitch from before the voting page is.
const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const key = (ticker) => String(ticker || '').trim().toUpperCase();

export function exitPitchIds(pitches, votes) {
  const ids = new Set();
  for (const p of pitches || []) {
    if (p.votedOutcome) continue;
    const linked = (votes || []).filter((v) => v.pitchId != null && v.pitchId === p.id);
    if (linked.length > 0) {
      if (linked.every((v) => v.kind === 'sell')) ids.add(p.id);
      continue;
    }
    const at = new Date(p.date).getTime();
    let nearest = null;
    let nearestGap = Infinity;
    for (const v of votes || []) {
      // A vote linked to some other pitch is about that pitch.
      if (v.pitchId != null || key(v.ticker) !== key(p.ticker)) continue;
      const gap = Math.abs(new Date(v.createdAt).getTime() - at);
      if (gap <= WINDOW_MS && gap < nearestGap) {
        nearest = v;
        nearestGap = gap;
      }
    }
    if (nearest?.kind === 'sell') ids.add(p.id);
  }
  return ids;
}

export async function loadExitPitchIds(db, pitches) {
  if (!pitches?.length) return new Set();
  const votes = await db.votingSession.findMany({
    select: { ticker: true, kind: true, createdAt: true, pitchId: true },
  });
  return exitPitchIds(pitches, votes);
}
