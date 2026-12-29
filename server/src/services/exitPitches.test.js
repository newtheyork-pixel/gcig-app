import test from 'node:test';
import assert from 'node:assert/strict';
import { exitPitchIds } from './exitPitches.js';

const pitch = (over = {}) => ({
  id: 1, ticker: 'MLAB', date: '2026-11-04T18:50:00Z', votedOutcome: null, ...over,
});
const vote = (over = {}) => ({
  ticker: 'MLAB', kind: 'sell', createdAt: '2026-11-04T19:22:00Z', pitchId: null, ...over,
});

test('a pitch with a sell vote opened at the same meeting is an exit pitch', () => {
  assert.deepEqual([...exitPitchIds([pitch()], [vote()])], [1]);
});

test('tickers match whatever the case or spacing', () => {
  assert.equal(exitPitchIds([pitch({ ticker: ' mlab' })], [vote()]).has(1), true);
});

test('the pitch that got the stock bought keeps its credit when a sell vote comes later', () => {
  const buy = pitch({ date: '2026-05-06T17:50:00Z' });
  assert.equal(exitPitchIds([buy], [vote()]).size, 0);
});

test('a buy vote linked to the pitch settles it, even with a sell vote the same day', () => {
  const votes = [vote({ createdAt: '2026-11-04T18:51:00Z' }), vote({ kind: 'buy', pitchId: 1 })];
  assert.equal(exitPitchIds([pitch()], votes).size, 0);
});

test('the closer of two unlinked votes decides', () => {
  const votes = [vote({ createdAt: '2026-11-09T19:00:00Z' }), vote({ kind: 'buy' })];
  assert.equal(exitPitchIds([pitch()], votes).size, 0);
});

test('a sell vote on another ticker, or linked to another pitch, says nothing', () => {
  assert.equal(exitPitchIds([pitch()], [vote({ ticker: 'ROBO' }), vote({ pitchId: 9 })]).size, 0);
});

test('no votes and an outcome set by hand both leave a pitch alone', () => {
  assert.equal(exitPitchIds([pitch()], []).size, 0);
  assert.equal(exitPitchIds([pitch({ votedOutcome: 'Buy' })], [vote()]).size, 0);
});
