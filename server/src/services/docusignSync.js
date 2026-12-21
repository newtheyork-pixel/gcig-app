// Keeps the site's copy of an envelope's status in step with DocuSign.
//
// DocuSign is meant to tell us when an envelope is signed (the Connect
// webhook). When that call does not arrive, a signed approval sits at
// "sent" on the site for good. So the server also asks DocuSign itself,
// once an hour, about every envelope it still believes is open.
import prisma from '../db.js';
import { getEnvelope as fetchEnvelope, isConfigured } from './docusign.js';

const OPEN_STATUSES = ['sent', 'delivered'];
// An envelope DocuSign has not closed after this long has expired there.
const MAX_AGE_DAYS = 180;

export function normalizeEnvelopeStatus(raw) {
  return String(raw || '').toLowerCase() || null;
}

// What to store on a row, given what DocuSign says about its envelope.
// Pure. The signing time is DocuSign's own when it gives one: the moment
// we happened to hear about it can be months later.
export function envelopeUpdate(row, env, now = new Date()) {
  const docusignStatus = normalizeEnvelopeStatus(env?.status) || row.docusignStatus || null;
  let docusignCompletedAt = row.docusignCompletedAt ?? null;
  if (docusignStatus === 'completed') {
    const signed = env?.completedDateTime ? new Date(env.completedDateTime) : null;
    if (signed && !Number.isNaN(signed.getTime())) docusignCompletedAt = signed;
    else if (!docusignCompletedAt) docusignCompletedAt = now;
  }
  return { docusignStatus, docusignCompletedAt };
}

const sameMoment = (a, b) => (a ? new Date(a).getTime() : 0) === (b ? new Date(b).getTime() : 0);

// Ask DocuSign about every envelope the site still shows as open.
export async function syncOpenEnvelopes({
  db = prisma,
  getEnvelope = fetchEnvelope,
  configured = isConfigured,
  now = new Date(),
  limit = 20,
} = {}) {
  if (!configured()) return { checked: 0, changed: 0, failed: 0, skipped: 'not-configured' };
  const where = {
    docusignEnvelopeId: { not: null },
    docusignStatus: { in: OPEN_STATUSES },
    docusignSentAt: { gte: new Date(now.getTime() - MAX_AGE_DAYS * 86_400_000) },
  };
  const find = { where, orderBy: { id: 'desc' }, take: limit };
  const [requests, sessions] = await Promise.all([
    db.tradeRequest.findMany(find),
    db.votingSession.findMany(find),
  ]);
  const out = { checked: 0, changed: 0, failed: 0 };
  for (const [model, rows] of [['tradeRequest', requests], ['votingSession', sessions]]) {
    for (const row of rows) {
      out.checked += 1;
      try {
        const next = envelopeUpdate(row, await getEnvelope(row.docusignEnvelopeId), now);
        if (
          next.docusignStatus !== row.docusignStatus ||
          !sameMoment(next.docusignCompletedAt, row.docusignCompletedAt)
        ) {
          await db[model].update({ where: { id: row.id }, data: next });
          out.changed += 1;
        }
      } catch {
        // One envelope that cannot be read must not stop the rest.
        out.failed += 1;
      }
    }
  }
  return out;
}
