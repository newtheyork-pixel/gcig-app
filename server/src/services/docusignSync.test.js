import test from 'node:test';
import assert from 'node:assert/strict';
import { envelopeUpdate, normalizeEnvelopeStatus, syncOpenEnvelopes } from './docusignSync.js';

const now = new Date('2026-12-21T22:00:00Z');

test('status is stored in lower case, and nothing stays nothing', () => {
  assert.equal(normalizeEnvelopeStatus('Completed'), 'completed');
  assert.equal(normalizeEnvelopeStatus(''), null);
  assert.equal(normalizeEnvelopeStatus(undefined), null);
});

test('a signed envelope takes the signing time DocuSign gives', () => {
  const row = { docusignStatus: 'sent', docusignCompletedAt: null };
  const next = envelopeUpdate(row, { status: 'completed', completedDateTime: '2026-11-17T15:04:05.000Z' }, now);
  assert.equal(next.docusignStatus, 'completed');
  assert.equal(next.docusignCompletedAt.toISOString(), '2026-11-17T15:04:05.000Z');
});

test('a wrong saved signing time is put right from DocuSign', () => {
  const row = { docusignStatus: 'completed', docusignCompletedAt: new Date('2026-12-21T22:31:59Z') };
  const next = envelopeUpdate(row, { status: 'completed', completedDateTime: '2026-11-17T15:04:05Z' }, now);
  assert.equal(next.docusignCompletedAt.toISOString(), '2026-11-17T15:04:05.000Z');
});

test('with no signing time from DocuSign, a saved one is kept, else now', () => {
  const saved = new Date('2026-08-24T10:00:00Z');
  assert.equal(
    envelopeUpdate({ docusignStatus: 'sent', docusignCompletedAt: saved }, { status: 'completed' }, now)
      .docusignCompletedAt,
    saved
  );
  assert.equal(
    envelopeUpdate({ docusignStatus: 'sent', docusignCompletedAt: null }, { status: 'completed' }, now)
      .docusignCompletedAt,
    now
  );
  assert.equal(
    envelopeUpdate(
      { docusignStatus: 'sent', docusignCompletedAt: null },
      { status: 'completed', completedDateTime: 'not a date' },
      now
    ).docusignCompletedAt,
    now
  );
});

test('an envelope that is not signed gets no signing time', () => {
  const row = { docusignStatus: 'sent', docusignCompletedAt: null };
  assert.deepEqual(envelopeUpdate(row, { status: 'delivered' }, now), {
    docusignStatus: 'delivered',
    docusignCompletedAt: null,
  });
  assert.deepEqual(envelopeUpdate(row, { status: 'voided' }, now), {
    docusignStatus: 'voided',
    docusignCompletedAt: null,
  });
  // No status in the answer: keep what is stored.
  assert.deepEqual(envelopeUpdate(row, {}, now), { docusignStatus: 'sent', docusignCompletedAt: null });
});

function fakeDb({ requests = [], sessions = [] }) {
  const updates = [];
  const finds = [];
  const table = (name, rows) => ({
    findMany: async (args) => {
      finds.push({ name, args });
      return rows;
    },
    update: async (args) => {
      updates.push({ name, ...args });
      return {};
    },
  });
  return { updates, finds, tradeRequest: table('tradeRequest', requests), votingSession: table('votingSession', sessions) };
}

test('the hourly check updates what changed and leaves the rest alone', async () => {
  const db = fakeDb({
    requests: [
      { id: 11, docusignEnvelopeId: 'env-signed', docusignStatus: 'sent', docusignCompletedAt: null },
      { id: 12, docusignEnvelopeId: 'env-waiting', docusignStatus: 'sent', docusignCompletedAt: null },
      { id: 13, docusignEnvelopeId: 'env-broken', docusignStatus: 'sent', docusignCompletedAt: null },
    ],
    sessions: [{ id: 5, docusignEnvelopeId: 'env-declined', docusignStatus: 'delivered', docusignCompletedAt: null }],
  });
  const getEnvelope = async (id) => {
    if (id === 'env-signed') return { status: 'completed', completedDateTime: '2026-12-16T18:00:00Z' };
    if (id === 'env-waiting') return { status: 'sent' };
    if (id === 'env-declined') return { status: 'declined' };
    throw new Error('DocuSign envelope fetch failed (404)');
  };
  const r = await syncOpenEnvelopes({ db, getEnvelope, configured: () => true, now });
  assert.deepEqual(r, { checked: 4, changed: 2, failed: 1 });
  assert.deepEqual(db.updates, [
    {
      name: 'tradeRequest',
      where: { id: 11 },
      data: { docusignStatus: 'completed', docusignCompletedAt: new Date('2026-12-16T18:00:00Z') },
    },
    { name: 'votingSession', where: { id: 5 }, data: { docusignStatus: 'declined', docusignCompletedAt: null } },
  ]);
  // Only open envelopes, and none older than the cut-off, are asked about.
  const where = db.finds[0].args.where;
  assert.deepEqual(where.docusignStatus, { in: ['sent', 'delivered'] });
  assert.deepEqual(where.docusignEnvelopeId, { not: null });
  assert.equal(where.docusignSentAt.gte.toISOString(), '2026-06-24T22:00:00.000Z');
});

test('with DocuSign not set up, nothing is read', async () => {
  const db = fakeDb({});
  const r = await syncOpenEnvelopes({ db, configured: () => false, now });
  assert.deepEqual(r, { checked: 0, changed: 0, failed: 0, skipped: 'not-configured' });
  assert.equal(db.finds.length, 0);
});
