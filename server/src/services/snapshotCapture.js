import prisma from '../db.js';
import { getSheetPortfolio } from './sheetPortfolio.js';

/**
 * Saving the day's closing value, once, under the right day.
 *
 * Two things used to write PortfolioSnapshot. Every load of the portfolio
 * page overwrote today's row with the live total, so a day's saved value
 * was whatever the last visitor saw, often a mid-session price. And the
 * nightly job stamped the server's date at the moment it ran; it runs
 * hours late, after midnight UTC, so it filed each close under the next
 * day.
 *
 * Now there is one writer and one rule: a row is the book's value at a
 * New York close, filed under that session's date. While the market is
 * open the live total is not a close, so nothing is written. And a day
 * is saved once: a later call leaves a saved row alone, so a trade or a
 * deposit booked that evening cannot leak into the day's close.
 */

const OPEN_MIN = 9 * 60 + 30; // 09:30 New York
// The close is 16:00. The price feed can lag by up to twenty minutes, so
// the close is treated as settled from 16:20.
const SETTLED_MIN = 16 * 60 + 20;

const NY_PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  weekday: 'short',
  hourCycle: 'h23',
});
const DOW = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

// The wall clock in New York: calendar date, weekday (0 = Sunday) and
// minutes since midnight.
export function nyClock(now = new Date()) {
  const p = {};
  for (const part of NY_PARTS.formatToParts(now)) p[part.type] = part.value;
  return {
    iso: `${p.year}-${p.month}-${p.day}`,
    dow: DOW[p.weekday],
    minutes: Number(p.hour) * 60 + Number(p.minute),
  };
}

const isWeekday = (dow) => dow >= 1 && dow <= 5;

// True from the open until the close has settled. In that window the
// live total is a mid-session price and must not be saved as a close.
export function marketOpen(now = new Date()) {
  const c = nyClock(now);
  return isWeekday(c.dow) && c.minutes >= OPEN_MIN && c.minutes < SETTLED_MIN;
}

// The date (YYYY-MM-DD) of the latest New York session whose close has
// settled. Weekends step back to Friday. Market holidays are not known
// here: a holiday gets a row that repeats the prior close, which is the
// book's value that day. `cutoffMinutes` is the time of day from which
// today counts; the daily brief passes 16:00, the bell itself.
export function lastCompletedSession(now = new Date(), cutoffMinutes = SETTLED_MIN) {
  const c = nyClock(now);
  let day = new Date(`${c.iso}T12:00:00Z`);
  let dow = c.dow;
  if (!(isWeekday(dow) && c.minutes >= cutoffMinutes)) {
    do {
      day = new Date(day.getTime() - 24 * 60 * 60 * 1000);
      dow = (dow + 6) % 7;
    } while (!isWeekday(dow));
  }
  return day.toISOString().slice(0, 10);
}

// Snapshots are stored at UTC midnight of their calendar day.
export const snapshotDate = (iso) => new Date(`${iso}T00:00:00Z`);

// The portfolio's move over the session in review: that session's saved
// close against the close before it. In the minutes after the bell the
// session's close is not saved yet; then the live book stands in for it,
// against the latest saved close. With neither, no move is stated: a
// stale one would read as today's. Pure. `snapshots` is newest first.
export function sessionMove({ session, today, snapshots, liveTotal }) {
  const iso = (d) => new Date(d).toISOString().slice(0, 10);
  const [latest, before] = snapshots || [];
  if (!latest) return null;
  if (iso(latest.date) === session) {
    return before ? { start: before.totalValue, end: latest.totalValue } : null;
  }
  if (today === session && liveTotal > 0) {
    return { start: latest.totalValue, end: liveTotal };
  }
  return null;
}

/**
 * Save the latest settled close, if it is not saved yet. Safe to call any
 * number of times.
 *
 * Returns one of:
 *   { ok: true, date, saved: true, totalValue, cashValue }   written now
 *   { ok: true, date, saved: false }                         already there
 *   { skipped: 'market-open', date }       no row, and no close to read yet
 *   { skipped: 'zero-total' | 'unpriced', date }
 */
export async function captureDailySnapshot({
  now = new Date(),
  db = prisma,
  getPortfolio = getSheetPortfolio,
} = {}) {
  const iso = lastCompletedSession(now);
  const date = snapshotDate(iso);

  const existing = await db.portfolioSnapshot.findUnique({ where: { date } });
  if (existing) return { ok: true, date: iso, saved: false };

  // The session has no row and the market is trading again: its close can
  // no longer be read from live prices. Say so and leave the gap visible.
  if (marketOpen(now)) return { skipped: 'market-open', date: iso };

  // Skip the memory cache so the close is read fresh.
  const data = await getPortfolio({ forceFresh: true });
  if (!(data?.totals?.totalValue > 0)) return { skipped: 'zero-total', date: iso };
  // A position with no price is not at its close. The sheet read counts
  // it as zero and the database read carries it at cost; either way the
  // total is not what the book was worth. Never save that as a close.
  if ((data.totals.unpricedCount ?? 0) > 0) return { skipped: 'unpriced', date: iso };

  const values = {
    totalValue: data.totals.totalValue,
    cashValue: data.totals.cashValue,
  };
  // Two callers can race past the check above; the upsert keeps that to
  // one row, and both read the same close.
  const snap = await db.portfolioSnapshot.upsert({
    where: { date },
    update: values,
    create: { date, ...values },
  });
  return { ok: true, date: iso, saved: true, totalValue: snap.totalValue, cashValue: snap.cashValue };
}
