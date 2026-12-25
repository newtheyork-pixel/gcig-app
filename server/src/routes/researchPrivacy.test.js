import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

// The rule, tested through the real routers over a real socket, because
// every hole this closes was a route that never asked. Testing the
// helper alone would have passed on the day the drive was open.

// Anything the doubles below do not cover fails here, and never on a real database.
process.env.DATABASE_URL = 'postgresql://nobody@127.0.0.1:1/none';
process.env.JWT_SECRET = 'test-only';
process.env.SUPER_ADMIN_EMAIL = 'owner@example.com';
process.env.GUEST_EMAILS = 'guest@example.com';

const { default: prisma } = await import('../db.js');
const { issueJwt } = await import('../middleware/auth.js');
const { default: davRoutes } = await import('./dav.js');
const { default: researchRoutes } = await import('./research.js');
const { default: filesRoutes } = await import('./files.js');
const { default: labelingRoutes } = await import('./outreachLabeling.js');
const { default: callRoutes } = await import('./calls.js');
const { default: reportRoutes } = await import('./reports.js');
const { default: terminalRoutes } = await import('./terminal.js');

const USERS = [
  { id: 1, name: 'O', email: 'owner@example.com', role: 'President', extraRoles: [], tokenVersion: 0 },
  { id: 2, name: 'P', email: 'president@example.com', role: 'President', extraRoles: [], tokenVersion: 0 },
  { id: 3, name: 'G', email: 'guest@example.com', role: 'Analyst', extraRoles: [], tokenVersion: 0 },
  { id: 4, name: 'J', email: 'junior@example.com', role: 'JuniorAnalyst', extraRoles: [], tokenVersion: 0 },
];
const now = new Date('2026-01-01');
const P = [
  { id: 10, ticker: 'AAA', name: 'Open', ownerOnly: false },
  { id: 20, ticker: 'BBB', name: 'Secret', ownerOnly: true },
  { id: 30, ticker: 'LISN', name: 'Guest open', ownerOnly: false },
].map((p) => ({ brief: null, aims: [], folder: null, updatedAt: now, createdAt: now, ...p }));
const A = [
  { id: 100, projectId: 10, title: 'Data/open.csv', ownerOnly: false },
  { id: 101, projectId: 10, title: 'Data/hidden.csv', ownerOnly: true },
  { id: 200, projectId: 20, title: 'Data/secret.csv', ownerOnly: false },
  { id: 201, projectId: 20, title: 'Data/binned.csv', ownerOnly: false, trashedAt: now },
  { id: 300, projectId: 30, title: 'Data/lindt.csv', ownerOnly: false },
  { id: 301, projectId: 30, title: 'Data/lindt-hidden.csv', ownerOnly: true },
  // One stored file, imported into an open project and a private one.
  { id: 102, projectId: 10, title: 'Data/both.csv', ownerOnly: false, fileRef: 'onedrive:SHARED' },
  { id: 202, projectId: 20, title: 'Data/both.csv', ownerOnly: false, fileRef: 'onedrive:SHARED' },
].map((a) => ({ trashedAt: null, filename: a.title.split('/')[1], fileRef: `onedrive:REF${a.id}`, updatedAt: now, kind: 'document', ...a }));
const I = [
  { id: 1000, projectId: 10, title: 'Open call' },
  { id: 2000, projectId: 20, title: 'Secret call', recordingRef: 'onedrive:AUDIO2000' },
  { id: 3000, projectId: null, title: 'No project call' },
].map((i) => ({ ticker: 'X', quarantined: false, reviewedAt: null, screenedAt: null, mnpiRisk: 'low', consentObtained: true, ...i }));

const T = [{ id: 51, projectId: 10, name: 'Open contact' }, { id: 52, projectId: 20, name: 'Secret contact' }];
const D = [
  { id: 61, targetId: 51, subject: 'Open letter' },
  { id: 62, targetId: 52, subject: 'Secret letter' },
].map((d) => ({ body: 'x', screenedAt: now, screenRisk: 'elevated', ...d }));

const S = [
  { id: 71, alias: 'Open source', tickers: ['AAA', 'BBB'], on: [51], calls: [1000, 2000] },
  { id: 72, alias: 'Secret source', tickers: ['BBB'], on: [52], calls: [2000] },
  { id: 73, alias: 'Secret tag only', tickers: ['BBB'], on: [], calls: [] },
  { id: 74, alias: 'Loose source', tickers: ['ZZZ'], on: [], calls: [] },
  { id: 75, alias: 'Secret, not used yet', tickers: [], on: [], calls: [], createdById: 1 },
  { id: 76, alias: 'Typed in by the president', tickers: ['BBB'], on: [], calls: [], createdById: 2 },
].map((x) => ({ relationship: 'Other', fullName: `${x.alias} name`, ...x }));
const REPORTS = [
  { id: 81, title: 'Open report', fileUrl: 'onedrive:DECK81' },
  { id: 82, title: 'Report naming a private file', fileUrl: 'onedrive:REF200' },
].map((r) => ({ author: 'A', date: now, ticker: null, description: null, ...r }));

const withProject = (r) => ({ ...r, project: P.find((p) => p.id === r.projectId) || null });
// Enough of Prisma's `where` for these routes. An operator it does not
// know throws, so a new filter cannot be ignored and pass by accident.
function matches(row, where = {}) {
  return Object.entries(where || {}).every(([k, v]) => {
    if (v === undefined) return true;
    if (k === 'OR') return v.some((w) => matches(row, w));
    if (k === 'AND') return v.every((w) => matches(row, w));
    if (k === 'NOT') return !matches(row, v);
    const x = row[k] ?? null;
    if (v === null || typeof v !== 'object' || v instanceof Date) return x === v;
    if (['project', 'interview', 'target', 'draft'].includes(k)) return !!x && matches(x, v);
    return Object.entries(v).every(([op, y]) => {
      if (op === 'mode') return true;
      if (op === 'equals') return String(x).toLowerCase() === String(y).toLowerCase();
      if (op === 'in') return y.includes(x);
      if (op === 'not') return x !== y;
      if (op === 'some') return x.some((r) => matches(r, y));
      if (op === 'none') return !x.some((r) => matches(r, y));
      if (op === 'has') return x.includes(y);
      if (op === 'hasSome') return y.some((t) => x.includes(t));
      throw new Error(`test double does not know ${k}.${op}`);
    });
  });
}
const model = (rows, more = {}) => ({
  findMany: async ({ where } = {}) => rows().filter((r) => matches(r, where)),
  findFirst: async ({ where } = {}) => rows().find((r) => matches(r, where)) || null,
  findUnique: async ({ where }) => rows().find((r) => r.id === where.id) || null,
  count: async ({ where } = {}) => rows().filter((r) => matches(r, where)).length,
  ...more,
});
const withTarget = (d) => ({ ...d, target: withProject(T.find((t) => t.id === d.targetId)) });
const wrote = [];
const never = async (a) => { wrote.push(a); return { id: 1 }; };
// A write to a row that is not there fails, as the database has it.
const edits = (rows) => {
  const edit = async (a) => {
    if (!rows.some((r) => r.id === a.where.id)) throw Object.assign(new Error('no row'), { code: 'P2025' });
    return never(a);
  };
  return { update: edit, delete: edit };
};
const withWork = (x) => ({
  ...x,
  targets: T.filter((t) => x.on.includes(t.id)).map(withProject),
  interviews: I.filter((i) => x.calls.includes(i.id)).map(withProject),
});
const counted = (rows, args) => rows.map((r) => ({
  ...r, _count: { interviews: r.interviews.filter((i) => matches(i, args?.include?._count?.select?.interviews?.where)).length },
}));
const DOUBLES = {
  user: { findUnique: async ({ where }) => USERS.find((u) => u.id === where.id) || null, findMany: async () => USERS },
  researchProject: model(() => P, edits(P)),
  researchArtifact: model(() => A.map(withProject), {
    ...edits(A), create: never,
    groupBy: async ({ where }) => P.map((p) => ({ projectId: p.id, _count: { _all: A.filter((a) => a.projectId === p.id && matches(withProject(a), where)).length }, _max: { updatedAt: now } })),
  }),
  interview: model(() => I.map(withProject), { ...edits(I), create: never }),
  researchSource: model(() => S.map(withWork), {
    findMany: async (a) => counted(S.map(withWork).filter((r) => matches(r, a?.where)), a),
  }),
  researchQuestion: model(() => [{ id: 91, projectId: 10 }, { id: 92, projectId: 20 }].map(withProject)),
  outreachMessage: model(() => [{ id: 41, targetId: 51 }, { id: 42, targetId: 52 }].map(withTarget), edits([{ id: 41 }, { id: 42 }])),
  siteVisit: model(() => []), researchValuation: model(() => []), callAttempt: model(() => []),
  researchSheet: {
    findUnique: async ({ where }) => (where.key === 'criteria' ? { key: 'criteria', updatedAt: now, data: { names: [{ t: 'ZZZQ' }] } } : null),
    upsert: async (a) => { wrote.push(a); return { key: a.where.key, updatedAt: now }; },
  },
  report: model(() => REPORTS, { ...edits(REPORTS), create: never }),
  pitch: model(() => []), event: model(() => []), pitchRequest: model(() => []), fileSummary: model(() => []),
  researchTarget: model(() => T.map(withProject), edits(T)),
  outreachDraft: model(() => D.map(withTarget), { update: never, create: never }),
  outreachScreenLabel: model(() => D.map((d) => ({
    draftId: d.id, draft: withTarget(d), screenRiskAtLabel: 'elevated', grokRisk: 'low', grokNote: null, humanRisk: null,
  })), { upsert: never }),
  researchClaim: model(() => I.map((i) => ({ id: i.id + 1, ticker: 'X', topic: 't', startMs: 0, text: i.title, interview: withProject(i) })), { update: never }),
};
for (const [k, v] of Object.entries(DOUBLES)) Object.defineProperty(prisma, k, { value: v, configurable: true });

let server; let base;
before(async () => {
  const app = express();
  app.use('/dav', davRoutes);
  app.use(express.json());
  app.use('/api/research', researchRoutes);
  app.use('/api/research', callRoutes);
  app.use('/api/files', filesRoutes);
  app.use('/api/outreach-labeling', labelingRoutes);
  app.use('/api/reports', reportRoutes);
  app.use('/api/terminal', terminalRoutes);
  server = http.createServer(app);
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const token = (id) => issueJwt(USERS.find((u) => u.id === id));
async function call(id, method, path, body) {
  const dav = path.startsWith('/dav');
  const res = await fetch(base + path, {
    method,
    headers: {
      Authorization: dav ? `Basic ${Buffer.from(`x:${token(id)}`).toString('base64')}` : `Bearer ${token(id)}`,
      ...(body && !dav ? { 'Content-Type': 'application/json' } : {}),
      ...(method === 'PROPFIND' ? { Depth: '1' } : {}),
    },
    body,
  });
  return { status: res.status, text: await res.text() };
}
const [OWNER, PRESIDENT, GUEST, JUNIOR] = [1, 2, 3, 4];

test('drive: a private folder is not listed, opened or written by a member, and the owner still has it', async () => {
  const mine = await call(OWNER, 'PROPFIND', '/dav/');
  assert.match(mine.text, /BBB/);
  for (const who of [PRESIDENT, GUEST]) {
    assert.doesNotMatch((await call(who, 'PROPFIND', '/dav/')).text, /BBB|Secret/);
    const inside = await call(who, 'PROPFIND', '/dav/BBB/');
    assert.equal(inside.status, 404);
    assert.doesNotMatch(inside.text, /secret/i);
    assert.equal((await call(who, 'GET', '/dav/BBB/Data/secret.csv')).status, 404);
    assert.notEqual((await call(who, 'PUT', '/dav/BBB/Data/secret.csv', 'x')).status, 201);
    assert.notEqual((await call(who, 'PUT', '/dav/BBB/new.csv', 'x')).status, 201);
  }
  assert.match((await call(OWNER, 'PROPFIND', '/dav/BBB/')).text, /Data/);
  // Trashed files leave the volume for everybody, or the next pull
  // downloads straight back the thing somebody just threw away.
  const folder = await call(OWNER, 'PROPFIND', '/dav/BBB/Data/');
  assert.match(folder.text, /secret\.csv/);
  assert.doesNotMatch(folder.text, /binned/);
  assert.equal(wrote.length, 0);
});

test('drive: a hidden file in an open folder is missing for a member and there for the owner', async () => {
  const theirs = await call(PRESIDENT, 'PROPFIND', '/dav/AAA/Data/');
  assert.match(theirs.text, /open\.csv/);
  assert.doesNotMatch(theirs.text, /hidden\.csv/);
  assert.equal((await call(PRESIDENT, 'GET', '/dav/AAA/Data/hidden.csv')).status, 404);
  assert.match((await call(OWNER, 'PROPFIND', '/dav/AAA/Data/')).text, /hidden\.csv/);
  assert.doesNotMatch((await call(GUEST, 'PROPFIND', '/dav/LISN/Data/')).text, /lindt-hidden/);
});

test('app: the manifest, the trash, interviews, claims and compliance leave private work out', async () => {
  for (const path of ['projects/manifest', 'artifacts/trashed', 'interviews', 'claims', 'compliance']) {
    const theirs = await call(PRESIDENT, 'GET', `/api/research/${path}`);
    const mine = await call(OWNER, 'GET', `/api/research/${path}`);
    assert.equal(theirs.status, 200, path);
    assert.equal(mine.status, 200, path);
    assert.doesNotMatch(theirs.text, /secret|binned|BBB/i, path);
    assert.match(mine.text, /secret|binned|BBB/i, path);
  }
  assert.match((await call(PRESIDENT, 'GET', '/api/research/interviews')).text, /No project call/);
});

test('app: a private record and one that does not exist get the same answer', async () => {
  // Any difference at all, in the code or the words, lets somebody walk
  // the numbers and learn which ones are hidden.
  for (const [method, path] of [
    ['GET', 'projects/20'], ['PATCH', 'projects/20'], ['DELETE', 'projects/20'], ['POST', 'projects/20/synthesize'],
    ['GET', 'projects/20/call-queue'], ['GET', 'projects/20/calls'], ['GET', 'projects/20/scheduled'],
    ['PATCH', 'artifacts/200'], ['POST', 'artifacts/200/trash'], ['POST', 'artifacts/201/restore'],
    ['DELETE', 'artifacts/200'], ['PATCH', 'artifacts/101'], ['GET', 'interviews/2000'],
    ['GET', 'targets/52'], ['PATCH', 'targets/52'], ['DELETE', 'messages/42'], ['DELETE', 'replies/42'],
  ]) {
    const missing = path.replace(/\d+/, '987654');
    const body = method === 'GET' ? undefined : '{"notes":"x","title":"x","name":"x"}';
    for (const who of [PRESIDENT, JUNIOR]) {
      const a = await call(who, method, `/api/research/${path}`, body);
      const b = await call(who, method, `/api/research/${missing}`, body);
      assert.deepEqual(a, b, `${method} ${path}`);
      assert.doesNotMatch(a.text, /secret|BBB/i, path);
    }
  }
  assert.equal(wrote.length, 0);
  assert.equal((await call(PRESIDENT, 'DELETE', '/api/research/replies/41')).status, 200);
  assert.equal(wrote.splice(0).length, 1);
});

test('app: a private project holding interviews cannot be deleted into the open', async () => {
  const r = await call(OWNER, 'DELETE', '/api/research/projects/20');
  assert.equal(r.status, 409);
  assert.equal(wrote.length, 0);
});

test('contacts: private work is not listed, counted, tagged or attachable', async () => {
  const list = JSON.parse((await call(PRESIDENT, 'GET', '/api/research/sources')).text);
  assert.deepEqual(list.map((x) => x.alias), ['Open source', 'Loose source', 'Typed in by the president']);
  assert.deepEqual(list[0].tickers, ['AAA']);
  assert.equal(list[0]._count.interviews, 1);
  // Their own contact keeps its tag. Losing it on save would say why.
  assert.deepEqual(list[2].tickers, ['BBB']);
  const found = JSON.parse((await call(PRESIDENT, 'GET', '/api/research/sources?ticker=BBB')).text);
  assert.deepEqual(found.map((x) => x.id), [76]);
  assert.equal((await call(JUNIOR, 'GET', '/api/research/sources?ticker=BBB')).text, '[]');
  const mine = JSON.parse((await call(OWNER, 'GET', '/api/research/sources?ticker=bbb')).text);
  assert.deepEqual(mine.map((x) => x.id), [71, 72, 73, 76]);
  assert.equal(mine[0]._count.interviews, 2);
  // Attaching a hidden contact to open work would put it on the list.
  assert.equal((await call(PRESIDENT, 'PATCH', '/api/research/targets/51', '{"sourceId":72}')).status, 400);
  assert.equal((await call(PRESIDENT, 'POST', '/api/research/interviews', '{"sourceId":72,"title":"x"}')).status, 400);
  assert.equal(wrote.length, 0);
});

test('downloads: knowing the storage id does not open a private file', async () => {
  for (const ref of ['REF200', 'ref200', 'REF201', 'REF101', 'AUDIO2000']) {
    for (const tail of ['', '/info', '/preview', '/summary']) {
      assert.equal((await call(PRESIDENT, 'GET', `/api/files/${ref}${tail}`)).status, 404, ref + tail);
    }
  }
  assert.equal((await call(PRESIDENT, 'GET', '/api/files/REF200%2F..%2FREF100')).status, 404);
  // An old version, or a deleted file: nothing names it any more.
  assert.equal((await call(PRESIDENT, 'GET', '/api/files/OLDVERSION')).status, 404);
  // Not refused by this rule: it gets as far as the storage, which is not connected here.
  for (const ref of ['REF100', 'SHARED', 'DECK81']) {
    assert.ok([500, 502, 503].includes((await call(PRESIDENT, 'GET', `/api/files/${ref}`)).status), ref);
  }
  assert.ok([500, 502, 503].includes((await call(OWNER, 'GET', '/api/files/REF200')).status));
});

test('downloads: a private file cannot be hung on a report and read there', async () => {
  const make = (fileUrl) => call(PRESIDENT, 'POST', '/api/reports', JSON.stringify({ title: 't', author: 'a', date: '2026-01-01', fileUrl }));
  for (const ref of ['REF200', 'ref200', 'REF101', 'OLDVERSION']) assert.equal((await make(`onedrive:${ref}`)).status, 400, ref);
  assert.equal((await call(PRESIDENT, 'PUT', '/api/reports/81', '{"fileUrl":"onedrive:REF200"}')).status, 400);
  assert.equal(wrote.length, 0);
  assert.equal((await make('https://example.com/deck.pdf')).status, 201);
  assert.equal((await call(PRESIDENT, 'PUT', '/api/reports/81', '{"fileUrl":"onedrive:DECK81"}')).status, 200);
  assert.equal(wrote.splice(0).length, 2);
  // One that was already hung there stays shut to a member.
  assert.equal((await call(PRESIDENT, 'GET', '/api/terminal/research/report:82')).status, 404);
  assert.equal((await call(PRESIDENT, 'GET', '/api/terminal/research/report:81')).status, 200);
});

test('letters: a private contact is not in the review queue, the scores or the prompt', async () => {
  for (const path of ['queue', 'metrics']) {
    const theirs = await call(PRESIDENT, 'GET', `/api/outreach-labeling/${path}`);
    assert.equal(theirs.status, 200, path);
    assert.match(theirs.text, /Open letter/, path);
    assert.doesNotMatch(theirs.text, /Secret/, path);
    assert.match((await call(OWNER, 'GET', `/api/outreach-labeling/${path}`)).text, /Secret letter/, path);
  }
  assert.equal((await call(PRESIDENT, 'GET', '/api/outreach-labeling/62/grok-prompt')).status, 404);
  assert.equal((await call(PRESIDENT, 'GET', '/api/outreach-labeling/61/grok-prompt')).status, 200);
  assert.equal((await call(PRESIDENT, 'POST', '/api/outreach-labeling/62/claude', '{"risk":"low"}')).status, 404);
  assert.equal((await call(PRESIDENT, 'POST', '/api/outreach-labeling/62', '{"humanRisk":"low"}')).status, 404);
  assert.equal(wrote.length, 0);
});

test('app: a request body cannot name a private project either', async () => {
  const r = await call(PRESIDENT, 'POST', '/api/research/interviews', JSON.stringify({ sourceId: 71, title: 'x', projectId: 20 }));
  assert.equal(r.status, 400);
  assert.equal(wrote.length, 0);
  const ok = await call(PRESIDENT, 'POST', '/api/research/interviews', JSON.stringify({ sourceId: 71, title: 'x', projectId: 10 }));
  assert.equal(ok.status, 201);
  assert.equal(wrote.splice(0).length, 1);
  assert.equal((await call(PRESIDENT, 'POST', '/api/research/claims/1001/link', '{"questionId":92}')).status, 400);
  assert.equal(wrote.length, 0);
  assert.equal((await call(PRESIDENT, 'POST', '/api/research/claims/1001/link', '{"questionId":91}')).status, 200);
  assert.equal(wrote.splice(0).length, 1);
});

test('drive: a save over a file already in the project is taken as PUT and as POST', async () => {
  // The Mac app sends POST. With PUT alone there was no route for it, so
  // the answer was 404 and the save never left the Mac. Sent without a
  // file, both must reach the handler and be told so.
  for (const method of ['PUT', 'POST']) {
    const r = await call(PRESIDENT, method, '/api/research/artifacts/100/file');
    assert.equal(r.status, 400, method);
    assert.match(r.text, /No file uploaded/, method);
  }
});

test('sheets: the owner reads and loads one, and nobody else can tell it is there', async () => {
  const mine = await call(OWNER, 'GET', '/api/research/sheets/criteria');
  assert.equal(mine.status, 200);
  assert.match(mine.text, /ZZZQ/);
  // A member gets the reply a mistyped key gets, word for word.
  const none = await call(OWNER, 'GET', '/api/research/sheets/nothing-here');
  assert.equal(none.status, 404);
  for (const who of [PRESIDENT, JUNIOR]) {
    const r = await call(who, 'GET', '/api/research/sheets/criteria');
    assert.equal(r.status, 404);
    assert.equal(r.text, none.text);
    const w = await call(who, 'PUT', '/api/research/sheets/criteria', '{"data":{"names":[]}}');
    assert.equal(w.status, 404);
    assert.equal(w.text, none.text);
  }
  const guest = await call(GUEST, 'GET', '/api/research/sheets/criteria');
  assert.equal(guest.status, 403);
  assert.doesNotMatch(guest.text, /ZZZQ/);
  assert.equal(wrote.length, 0);
  // The owner's load replaces the whole document. A list is not one.
  assert.equal((await call(OWNER, 'PUT', '/api/research/sheets/criteria', '{"data":[1]}')).status, 400);
  assert.equal(wrote.length, 0);
  assert.equal((await call(OWNER, 'PUT', '/api/research/sheets/criteria', '{"data":{"names":[]}}')).status, 200);
  assert.equal(wrote.splice(0).length, 1);
});
