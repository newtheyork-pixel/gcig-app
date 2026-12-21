import test from 'node:test';
import assert from 'node:assert/strict';
import { inboundIds, alreadyRecorded, recordedIds } from './replySeen.js';

const ours = { gmailMessageId: 'g-ours', isFromUs: true };
const oldReply = { gmailMessageId: 'g-old', isFromUs: false };
const newReply = { gmailMessageId: 'g-new', isFromUs: false };

// A stand-in for the one Prisma call the lookup makes.
function fakePrisma(held, calls = []) {
  return {
    outreachMessage: {
      findMany: async (args) => {
        calls.push(args);
        return held
          .filter((id) => args.where.gmailMessageId.in.includes(id))
          .map((id) => ({ gmailMessageId: id }));
      },
    },
  };
}

test('only inbound letters are looked up, once each', () => {
  assert.deepEqual(inboundIds([ours, oldReply, newReply, oldReply]), ['g-old', 'g-new']);
});

test('a thread with no inbound letter asks the ledger nothing', async () => {
  const calls = [];
  const known = await recordedIds(fakePrisma(['g-ours'], calls), [ours]);
  assert.equal(known.size, 0);
  assert.equal(calls.length, 0);
});

test('a reply the ledger holds is skipped, a new one is read', async () => {
  const calls = [];
  const known = await recordedIds(fakePrisma(['g-old'], calls), [ours, oldReply, newReply]);
  assert.equal(calls.length, 1);
  assert.equal(alreadyRecorded(oldReply, known), true);
  assert.equal(alreadyRecorded(newReply, known), false);
});

test('a letter with no id is treated as new', () => {
  assert.equal(alreadyRecorded({ isFromUs: false }, new Set(['g-old'])), false);
  assert.deepEqual(inboundIds([{ isFromUs: false }, null]), []);
});

test('a failed lookup skips nothing, so the old path still runs', async () => {
  const broken = { outreachMessage: { findMany: async () => { throw new Error('db down'); } } };
  const known = await recordedIds(broken, [oldReply, newReply]);
  assert.equal(alreadyRecorded(oldReply, known), false);
  assert.equal(alreadyRecorded(newReply, known), false);
});
