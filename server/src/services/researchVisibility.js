// One answer to "may this person see this research?", for every surface.
//
// ownerOnly was enforced route by route, and each surface that was added
// later had to remember it. The drive filtered for guests and not for
// members, so a member who mounted it could open every private folder.
// The interview, claim and compliance lists never asked at all, and the
// manifest printed the names of projects the same person was refused.
// A privacy rule kept on some read paths and not others is not a rule,
// so the rule lives here and the routes borrow it.

import { isSuperAdminEmail } from '../middleware/auth.js';

/** Prisma `where` for projects this person may see. */
export function visibleProjects(user) {
  return isSuperAdminEmail(user?.email) ? {} : { ownerOnly: false };
}

/** Prisma `where` for artifacts, inside a project they may see. */
export function visibleArtifacts(user) {
  return isSuperAdminEmail(user?.email)
    ? {}
    : { ownerOnly: false, project: { ownerOnly: false } };
}

/**
 * Prisma `where` for interviews. One filed under no project is an
 * ordinary club interview and stays visible.
 */
export function visibleInterviews(user) {
  return isSuperAdminEmail(user?.email)
    ? {}
    : { OR: [{ projectId: null }, { project: { ownerOnly: false } }] };
}

/** Prisma `where` for outreach letters, which hang off a contact. */
export function visibleDrafts(user) {
  return isSuperAdminEmail(user?.email) ? {} : { target: { project: { ownerOnly: false } } };
}

/**
 * Who on a watch list may be told about this project. An email is a
 * read, and a list written before a project went private still names
 * the people who were on it then.
 */
export function allowedReaders(emails, project) {
  const list = (emails || []).filter((e) => /@/.test(e));
  return project?.ownerOnly ? list.filter((e) => isSuperAdminEmail(e)) : list;
}

/** Is this contact on a project only the owner may see? */
export async function isPrivateTarget(db, targetId) {
  const t = await db.researchTarget.findUnique({
    where: { id: targetId }, select: { project: { select: { ownerOnly: true } } },
  });
  return !!t?.project?.ownerOnly;
}

const OF_PROJECT = { select: { project: { select: { ownerOnly: true } } } };
const OF_TARGET = { select: { target: OF_PROJECT } };

// First path segment → how to find out whether that record is private.
// Ids are sequential, so a route that edits a record by number and
// answers with the row is a read path like any other.
const LOOKUP = {
  projects: (db, id) => db.researchProject.findUnique({ where: { id }, select: { ownerOnly: true } })
    .then((p) => !!p?.ownerOnly),
  artifacts: (db, id) => db.researchArtifact.findUnique({
    where: { id }, select: { ownerOnly: true, project: { select: { ownerOnly: true } } },
  }).then((a) => !!(a?.ownerOnly || a?.project?.ownerOnly)),
  questions: (db, id) => db.researchQuestion.findUnique({ where: { id }, ...OF_PROJECT })
    .then((r) => !!r?.project?.ownerOnly),
  targets: (db, id) => db.researchTarget.findUnique({ where: { id }, ...OF_PROJECT })
    .then((r) => !!r?.project?.ownerOnly),
  visits: (db, id) => db.siteVisit.findUnique({ where: { id }, ...OF_PROJECT })
    .then((r) => !!r?.project?.ownerOnly),
  valuations: (db, id) => db.researchValuation.findUnique({ where: { id }, ...OF_PROJECT })
    .then((r) => !!r?.project?.ownerOnly),
  calls: (db, id) => db.callAttempt.findUnique({ where: { id }, ...OF_PROJECT })
    .then((r) => !!r?.project?.ownerOnly),
  interviews: (db, id) => db.interview.findUnique({ where: { id }, ...OF_PROJECT })
    .then((r) => !!r?.project?.ownerOnly),
  claims: (db, id) => db.researchClaim.findUnique({
    where: { id }, select: { interview: OF_PROJECT },
  }).then((r) => !!r?.interview?.project?.ownerOnly),
  drafts: (db, id) => db.outreachDraft.findUnique({ where: { id }, ...OF_TARGET })
    .then((r) => !!r?.target?.project?.ownerOnly),
  messages: (db, id) => db.outreachMessage.findUnique({ where: { id }, ...OF_TARGET })
    .then((r) => !!r?.target?.project?.ownerOnly),
};
// The old name for a message, still routed.
LOOKUP.replies = LOOKUP.messages;

// The largest id the column holds. No row has it.
const NO_SUCH_ID = 2147483647;

/**
 * What a request path names, read the way Express will read it: the
 * literal part in any case, the id decoded and put through Number.
 */
export function recordInPath(path) {
  const m = /^\/([^/]+)\/([^/]+)/.exec(String(path || ''));
  if (!m) return null;
  const kind = m[1].toLowerCase();
  if (!Object.hasOwn(LOOKUP, kind)) return null;
  let id;
  try { id = Number(decodeURIComponent(m[2])); } catch { return null; }
  return Number.isInteger(id) ? { kind, id } : null;
}

/**
 * A private record is swapped for one that cannot exist, and the route
 * answers in its own words. Refusing here instead gave private ids a
 * reply of their own, so walking the numbers told a member which ones
 * were hidden. If the lookup itself fails the request is refused,
 * because "could not check" is not "allowed".
 */
export function hidePrivateRecords(db) {
  return async (req, res, next) => {
    if (isSuperAdminEmail(req.user?.email)) return next();
    const rec = recordInPath(req.path);
    if (!rec) return next();
    try {
      if (await LOOKUP[rec.kind](db, rec.id)) {
        const url = req.url.replace(/^(\/[^/?]+\/)[^/?]+/, `$1${NO_SUCH_ID}`);
        if (url === req.url) throw new Error('could not rewrite the path');
        req.url = url;
      }
    } catch (err) {
      console.error('research visibility check failed:', err.message);
      return res.status(500).json({ error: 'Could not load that' });
    }
    return next();
  };
}

/**
 * Prisma `where` for contacts, and the companies followed only in
 * private. A source has no project of its own, so it is judged by the
 * work it hangs off: shown if any of that is open. One that hangs off
 * nothing is shown unless it carries one of those companies or the
 * owner typed it in, since it may be waiting for private work or left
 * over from it. People always see what they typed in themselves, or a
 * contact vanishing on save would say its company is private.
 */
export async function visibleSourceWhere(db, user) {
  if (isSuperAdminEmail(user?.email)) return { where: {}, secret: [] };
  const projects = await db.researchProject.findMany({ select: { ticker: true, ownerOnly: true } });
  const up = (p) => String(p.ticker || '').toUpperCase();
  const open = new Set(projects.filter((p) => !p.ownerOnly).map(up));
  const secret = [...new Set(projects.filter((p) => p.ownerOnly).map(up))].filter((t) => t && !open.has(t));
  const people = await db.user.findMany({ select: { id: true, email: true } });
  const owners = people.filter((p) => isSuperAdminEmail(p.email)).map((p) => p.id);
  return {
    secret,
    where: {
      OR: [
        { interviews: { some: visibleInterviews(user) } },
        { targets: { some: { project: { ownerOnly: false } } } },
        ...(Number.isInteger(user?.id) ? [{ createdById: user.id }] : []),
        {
          interviews: { none: {} },
          targets: { none: {} },
          NOT: { OR: [{ tickers: { hasSome: secret } }, { createdById: { in: owners } }] },
        },
      ],
    },
  };
}

/** The contact list, with private work left out of the tags and counts. */
export async function visibleSources(db, user, ticker = null) {
  const { where, secret } = await visibleSourceWhere(db, user);
  const rows = await db.researchSource.findMany({
    where: { ...where, ...(ticker ? { tickers: { has: ticker } } : {}) },
    orderBy: { createdAt: 'desc' },
    include: { _count: { select: { interviews: { where: visibleInterviews(user) } } } },
  });
  const own = (r) => Number.isInteger(user?.id) && r.createdById === user.id;
  // Searching a private company must not find the open contacts tagged
  // with it: the hit alone would say the tag is there.
  return rows
    .filter((r) => own(r) || !ticker || !secret.includes(ticker))
    .map((r) => (own(r) ? r : { ...r, tickers: (r.tickers || []).filter((t) => !secret.includes(t)) }));
}

// Files sent up since the server started, and by whom. A form shows the
// file and its summary before it is saved, when no record names it yet.
const uploads = new Map();
export function rememberUpload(user, itemId) {
  if (uploads.size >= 2000) uploads.delete(uploads.keys().next().value);
  uploads.set(String(itemId).toLowerCase(), user?.id ?? null);
}

/**
 * May this person have the stored bytes behind this id?
 *
 * The storage takes an id and hands over whatever it names, and a member
 * who opened a file while its project was public still knows that id. So
 * the id is not the credential. Something they are allowed to see has to
 * name the file: open research first, then nothing private, then a
 * report, pitch, event or request, or an upload of their own. A file
 * nothing names is an old version or a deleted one, and stays shut.
 */
export async function mayOpenFile(db, user, itemId) {
  if (isSuperAdminEmail(user?.email)) return true;
  const id = String(itemId || '');
  if (!/^[\w!.-]+$/.test(id)) return false;
  const ref = `onedrive:${id}`;
  // Case is ignored because the storage ignores it. The database reads
  // an underscore as "any character" here, so equality is checked again.
  const like = { equals: ref, mode: 'insensitive' };
  const same = (v) => String(v || '').toLowerCase() === ref.toLowerCase();
  const inProject = { select: { ownerOnly: true } };
  const [artifacts, interviews] = await Promise.all([
    db.researchArtifact.findMany({
      where: { fileRef: like }, select: { fileRef: true, ownerOnly: true, project: inProject },
    }),
    db.interview.findMany({
      where: { recordingRef: like }, select: { recordingRef: true, project: inProject },
    }),
  ]);
  const named = [
    ...artifacts.filter((a) => same(a.fileRef)).map((a) => !!(a.ownerOnly || a.project?.ownerOnly)),
    ...interviews.filter((i) => same(i.recordingRef)).map((i) => !!i.project?.ownerOnly),
  ];
  if (named.length) return named.includes(false);
  if (uploads.has(id.toLowerCase()) && uploads.get(id.toLowerCase()) === (user?.id ?? null)) return true;
  const elsewhere = await Promise.all([
    db.report.findMany({ where: { fileUrl: like }, select: { fileUrl: true } }),
    db.pitch.findMany({ where: { slideshowUrl: like }, select: { slideshowUrl: true } }),
    db.event.findMany({ where: { slideshowUrl: like }, select: { slideshowUrl: true } }),
    db.pitchRequest.findMany({ where: { deckRef: like }, select: { deckRef: true } }),
  ]);
  return elsewhere.flat().some((r) => Object.values(r).some(same));
}

/** The same question for a link somebody is saving. A web address passes. */
export async function mayAttach(db, user, ref) {
  const s = String(ref || '');
  return !/^onedrive:/i.test(s) || mayOpenFile(db, user, s.slice('onedrive:'.length));
}

/** Route guard for the storage endpoints. */
export function refusePrivateFiles(db) {
  return async (req, res, next) => {
    try {
      if (await mayOpenFile(db, req.user, req.params.itemId)) return next();
      return res.status(404).json({ error: 'Not found' });
    } catch (err) {
      console.error('file visibility check failed:', err.message);
      return res.status(500).json({ error: 'Could not load that file' });
    }
  };
}
