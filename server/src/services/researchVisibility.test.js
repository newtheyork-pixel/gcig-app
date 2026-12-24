import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPER_ADMIN_EMAIL = 'owner@example.com';
const {
  allowedReaders, recordInPath, hidePrivateRecords, visibleArtifacts, visibleDrafts, visibleInterviews, visibleProjects,
} = await import('./researchVisibility.js');

const OWNER = { email: 'Owner@Example.com', role: 'President' };
const PRESIDENT = { email: 'president@example.com', role: 'President' };
const GUEST = { email: 'guest@example.com', isGuest: true };

test('only the owner gets an unfiltered query, whatever the role', () => {
  assert.deepEqual(visibleProjects(OWNER), {});
  assert.deepEqual(visibleArtifacts(OWNER), {});
  assert.deepEqual(visibleInterviews(OWNER), {});
  assert.deepEqual(visibleDrafts(OWNER), {});
  assert.deepEqual(visibleDrafts(PRESIDENT), { target: { project: { ownerOnly: false } } });
  for (const u of [PRESIDENT, GUEST, {}, null, undefined]) {
    assert.deepEqual(visibleProjects(u), { ownerOnly: false });
    assert.deepEqual(visibleArtifacts(u), { ownerOnly: false, project: { ownerOnly: false } });
    assert.deepEqual(visibleInterviews(u), { OR: [{ projectId: null }, { project: { ownerOnly: false } }] });
  }
});

test('price emails on a private project reach the owner and nobody else', () => {
  const list = ['owner@example.com', 'president@example.com', 'not an address'];
  assert.deepEqual(allowedReaders(list, { ownerOnly: true }), ['owner@example.com']);
  assert.deepEqual(allowedReaders(list, { ownerOnly: false }), list.slice(0, 2));
  assert.deepEqual(allowedReaders(null, null), []);
});

test('a path is read the way Express reads it', () => {
  assert.deepEqual(recordInPath('/projects/12'), { kind: 'projects', id: 12 });
  assert.deepEqual(recordInPath('/PROJECTS/12/calls'), { kind: 'projects', id: 12 });
  assert.deepEqual(recordInPath('/projects/%31%32'), { kind: 'projects', id: 12 });
  assert.deepEqual(recordInPath('/projects/0xC'), { kind: 'projects', id: 12 });
  assert.equal(recordInPath('/projects/manifest'), null);
  assert.equal(recordInPath('/artifacts/trashed'), null);
  assert.equal(recordInPath('/projects'), null);
  assert.equal(recordInPath('/constructor/1'), null);
});

const hidden = { project: { ownerOnly: true } };
const open = { project: { ownerOnly: false } };
function dbReturning(shape) {
  const one = (row) => ({ findUnique: async () => row });
  return {
    researchProject: one(shape.project),
    researchArtifact: one({ ownerOnly: false, ...shape }),
    researchQuestion: one(shape), researchTarget: one(shape), siteVisit: one(shape),
    researchValuation: one(shape), callAttempt: one(shape), interview: one(shape),
    researchClaim: one({ interview: shape }),
    outreachDraft: one({ target: shape }), outreachMessage: one({ target: shape }),
  };
}
async function run(db, path, user) {
  let status = 200; let passed = false;
  const res = { status(s) { status = s; return this; }, json() { return this; } };
  const req = { path, url: `${path}?x=1`, user };
  await hidePrivateRecords(db)(req, res, () => { passed = true; });
  if (!passed) return status;
  return req.url === `${path}?x=1` ? 'through' : req.url;
}
const KINDS = ['projects', 'artifacts', 'questions', 'targets', 'visits', 'valuations', 'calls', 'interviews', 'claims', 'drafts', 'messages', 'replies'];
const GONE = 2147483647;

test('every kind of record in a private project becomes one that does not exist', async () => {
  for (const k of KINDS) {
    assert.equal(await run(dbReturning(hidden), `/${k}/5`, PRESIDENT), `/${k}/${GONE}?x=1`, k);
    assert.equal(await run(dbReturning(hidden), `/${k}/5/anything`, GUEST), `/${k}/${GONE}/anything?x=1`, k);
    assert.equal(await run(dbReturning(hidden), `/${k}/5`, OWNER), 'through', k);
    assert.equal(await run(dbReturning(open), `/${k}/5`, PRESIDENT), 'through', k);
  }
});

test('a hidden file in an open project is refused too', async () => {
  const db = { researchArtifact: { findUnique: async () => ({ ownerOnly: true, project: { ownerOnly: false } }) } };
  assert.equal(await run(db, '/artifacts/9', PRESIDENT), `/artifacts/${GONE}?x=1`);
});

test('a lookup that fails refuses rather than lets through', async () => {
  const err = console.error; console.error = () => {};
  const db = { researchProject: { findUnique: async () => { throw new Error('down'); } } };
  assert.equal(await run(db, '/projects/1', PRESIDENT), 500);
  console.error = err;
});
