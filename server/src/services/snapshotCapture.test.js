import test from 'node:test';
import assert from 'node:assert/strict';
import {
  nyClock,
  marketOpen,
  lastCompletedSession,
  sessionMove,
  captureDailySnapshot,
} from './snapshotCapture.js';

const at = (iso) => new Date(iso);

// December is UTC-5 in New York, July is UTC-4.

test('the New York clock, winter and summer', () => {
  assert.deepEqual(nyClock(at('2026-12-21T21:45:00Z')), { iso: '2026-12-21', dow: 1, minutes: 16 * 60 + 45 });
  assert.deepEqual(nyClock(at('2026-07-08T20:30:00Z')), { iso: '2026-07-08', dow: 3, minutes: 16 * 60 + 30 });
  // Just after midnight UTC is still the evening before in New York.
  assert.deepEqual(nyClock(at('2026-12-22T00:52:00Z')), { iso: '2026-12-21', dow: 1, minutes: 19 * 60 + 52 });
});

test('after the close has settled, the session is today', () => {
  assert.equal(lastCompletedSession(at('2026-12-21T21:45:00Z')), '2026-12-21'); // Mon 16:45
  assert.equal(lastCompletedSession(at('2026-12-21T21:20:00Z')), '2026-12-21'); // Mon 16:20
  assert.equal(lastCompletedSession(at('2026-07-08T20:30:00Z')), '2026-07-08'); // Wed 16:30 summer
});

test('before the close has settled, the session is the weekday before', () => {
  assert.equal(lastCompletedSession(at('2026-12-21T21:10:00Z')), '2026-12-18'); // Mon 16:10 -> Fri
  assert.equal(lastCompletedSession(at('2026-12-21T13:00:00Z')), '2026-12-18'); // Mon 08:00 -> Fri
  assert.equal(lastCompletedSession(at('2026-07-08T20:10:00Z')), '2026-07-07'); // Wed 16:10 summer -> Tue
});

test('a job that runs late, after midnight UTC, still files the close under its own day', () => {
  // The nightly job landed at 00:52 UTC and stamped the 22nd. In New York
  // it was Monday evening and the close it read was Monday's.
  assert.equal(lastCompletedSession(at('2026-12-22T00:52:00Z')), '2026-12-21');
  // Pre-market on Tuesday: still Monday's close.
  assert.equal(lastCompletedSession(at('2026-12-22T09:40:00Z')), '2026-12-21');
});

test('weekends step back to Friday', () => {
  assert.equal(lastCompletedSession(at('2026-12-19T17:00:00Z')), '2026-12-18'); // Sat
  assert.equal(lastCompletedSession(at('2026-12-20T23:00:00Z')), '2026-12-18'); // Sun
  assert.equal(lastCompletedSession(at('2026-12-19T03:00:00Z')), '2026-12-18'); // Fri 22:00
});

test('the market counts as open from 09:30 until the close has settled', () => {
  assert.equal(marketOpen(at('2026-12-21T14:29:00Z')), false); // 09:29
  assert.equal(marketOpen(at('2026-12-21T14:30:00Z')), true); // 09:30
  assert.equal(marketOpen(at('2026-12-15T15:53:00Z')), true); // Tue 10:53
  assert.equal(marketOpen(at('2026-12-21T21:19:00Z')), true); // 16:19, feed may lag
  assert.equal(marketOpen(at('2026-12-21T21:20:00Z')), false); // 16:20
  assert.equal(marketOpen(at('2026-12-19T17:00:00Z')), false); // Saturday noon
  assert.equal(marketOpen(at('2026-07-08T13:30:00Z')), true); // 09:30 summer
});

// Stand-ins for the database and the book.
function fakeDb(rows = {}) {
  const calls = { upsert: [], findUnique: [] };
  return {
    calls,
    portfolioSnapshot: {
      findUnique: async (args) => {
        calls.findUnique.push(args);
        return rows[args.where.date.toISOString()] || null;
      },
      upsert: async (args) => {
        calls.upsert.push(args);
        return { date: args.where.date, ...args.update };
      },
    },
  };
}
const book = (totals) => {
  const seen = [];
  const fn = async (opts) => {
    seen.push(opts);
    return { totals };
  };
  fn.seen = seen;
  return fn;
};

test('after the close, the value is saved under the session date', async () => {
  const db = fakeDb();
  const getPortfolio = book({ totalValue: 1000, cashValue: 100, unpricedCount: 0 });
  const r = await captureDailySnapshot({ now: at('2026-12-22T00:52:00Z'), db, getPortfolio });
  assert.deepEqual(r, { ok: true, date: '2026-12-21', saved: true, totalValue: 1000, cashValue: 100 });
  assert.equal(db.calls.upsert.length, 1);
  assert.equal(db.calls.upsert[0].where.date.toISOString(), '2026-12-21T00:00:00.000Z');
  assert.deepEqual(getPortfolio.seen, [{ forceFresh: true }]);
});

test('a day already saved is left alone, and the book is not read', async () => {
  const db = fakeDb({ '2026-12-21T00:00:00.000Z': { id: 7 } });
  const getPortfolio = book({ totalValue: 2000, cashValue: 900 });
  // The evening retry, and the late nightly job the next morning.
  for (const now of ['2026-12-21T22:00:00Z', '2026-12-22T09:40:00Z']) {
    const r = await captureDailySnapshot({ now: at(now), db, getPortfolio });
    assert.deepEqual(r, { ok: true, date: '2026-12-21', saved: false });
  }
  assert.equal(db.calls.upsert.length, 0);
  assert.equal(getPortfolio.seen.length, 0);
});

test('while the market is open a missing day is reported, not filled with a live price', async () => {
  const getPortfolio = book({ totalValue: 1000, cashValue: 100 });
  const missing = fakeDb();
  const r1 = await captureDailySnapshot({ now: at('2026-12-15T15:53:00Z'), db: missing, getPortfolio });
  assert.deepEqual(r1, { skipped: 'market-open', date: '2026-12-14' });

  // With the day before saved, the same call is a quiet no-op.
  const present = fakeDb({ '2026-12-14T00:00:00.000Z': { id: 1 } });
  const r2 = await captureDailySnapshot({ now: at('2026-12-15T15:53:00Z'), db: present, getPortfolio });
  assert.deepEqual(r2, { ok: true, date: '2026-12-14', saved: false });

  assert.equal(missing.calls.upsert.length + present.calls.upsert.length, 0);
  assert.equal(getPortfolio.seen.length, 0);
});

test('a partial or empty total is never saved', async () => {
  const db = fakeDb();
  const now = at('2026-12-21T21:45:00Z');
  const unpriced = await captureDailySnapshot({ now, db, getPortfolio: book({ totalValue: 900, cashValue: 100, unpricedCount: 1 }) });
  assert.deepEqual(unpriced, { skipped: 'unpriced', date: '2026-12-21' });
  const zero = await captureDailySnapshot({ now, db, getPortfolio: book({ totalValue: 0, cashValue: 0 }) });
  assert.deepEqual(zero, { skipped: 'zero-total', date: '2026-12-21' });
  assert.equal(db.calls.upsert.length, 0);
});

test('the daily brief counts today from the bell, the save from the settled close', () => {
  const justAfterBell = at('2026-12-21T21:05:00Z'); // Mon 16:05
  assert.equal(lastCompletedSession(justAfterBell), '2026-12-18');
  assert.equal(lastCompletedSession(justAfterBell, 16 * 60), '2026-12-21');
  assert.equal(lastCompletedSession(at('2026-12-21T20:59:00Z'), 16 * 60), '2026-12-18'); // 15:59
  assert.equal(lastCompletedSession(at('2026-12-19T22:00:00Z'), 16 * 60), '2026-12-18'); // Sat
});

const row = (iso, totalValue) => ({ date: new Date(`${iso}T00:00:00Z`), totalValue });

test('the move in review is the saved close against the close before', () => {
  const snapshots = [row('2026-12-21', 1030), row('2026-12-18', 1000)];
  assert.deepEqual(
    sessionMove({ session: '2026-12-21', today: '2026-12-21', snapshots, liveTotal: 1031 }),
    { start: 1000, end: 1030 }
  );
  // Saturday: Friday's move, from the two saved closes.
  assert.deepEqual(
    sessionMove({
      session: '2026-12-18',
      today: '2026-12-19',
      snapshots: [row('2026-12-18', 1000), row('2026-12-17', 990)],
      liveTotal: 1000,
    }),
    { start: 990, end: 1000 }
  );
});

test('right after the bell the live book stands in for the unsaved close', () => {
  const snapshots = [row('2026-12-18', 1000), row('2026-12-17', 990)];
  assert.deepEqual(
    sessionMove({ session: '2026-12-21', today: '2026-12-21', snapshots, liveTotal: 1030 }),
    { start: 1000, end: 1030 }
  );
});

test('no move is stated when it would be a stale one', () => {
  const snapshots = [row('2026-12-18', 1000), row('2026-12-17', 990)];
  // Tuesday morning, Monday never saved: the live book is Tuesday's, not Monday's close.
  assert.equal(sessionMove({ session: '2026-12-21', today: '2026-12-22', snapshots, liveTotal: 1040 }), null);
  // The live book could not be read.
  assert.equal(sessionMove({ session: '2026-12-21', today: '2026-12-21', snapshots, liveTotal: undefined }), null);
  assert.equal(sessionMove({ session: '2026-12-21', today: '2026-12-21', snapshots: [], liveTotal: 1030 }), null);
  // One saved close only: nothing to compare it with.
  assert.equal(
    sessionMove({ session: '2026-12-21', today: '2026-12-21', snapshots: [row('2026-12-21', 1030)], liveTotal: 1030 }),
    null
  );
});
