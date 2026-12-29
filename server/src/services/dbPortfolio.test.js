import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// getDbPortfolio promises the exact shape getSheetPortfolio returns, and
// some fifteen readers rely on that without checking. The promise broke
// once already, silently: the sheet read reported how many held names
// had no price and the database read did not, so the daily close, which
// refuses to save while that count is above zero, could never refuse.
//
// This reads the two files rather than calling them. Calling either one
// needs a database and a live price feed, and the thing being pinned is
// the list of names in the object each returns.
function totalsKeys(file) {
  const src = readFileSync(new URL(file, import.meta.url), 'utf8');
  const found = [...src.matchAll(/totals:\s*\{([^{}]*)\}/g)];
  assert.equal(found.length, 1, `${file} should build its totals in one place`);
  return found[0][1]
    .split(',')
    .map((k) => k.split(':')[0].trim())
    .filter(Boolean)
    .sort();
}

test('the database book reports the same totals as the sheet book', () => {
  assert.deepEqual(totalsKeys('./dbPortfolio.js'), totalsKeys('./sheetPortfolio.js'));
});

test('the database book says how many held names it could not price', () => {
  assert.ok(totalsKeys('./dbPortfolio.js').includes('unpricedCount'));
  const src = readFileSync(new URL('./dbPortfolio.js', import.meta.url), 'utf8');
  assert.match(src, /if \(!priced\) \{\s*unpricedCount \+= 1;/);
});

test('the daily close still asks for that count before it saves', () => {
  const src = readFileSync(new URL('./snapshotCapture.js', import.meta.url), 'utf8');
  assert.match(src, /totals\.unpricedCount \?\? 0\) > 0\) return \{ skipped: 'unpriced'/);
});
