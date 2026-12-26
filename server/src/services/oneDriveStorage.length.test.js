import { test } from 'node:test';
import assert from 'node:assert/strict';
import { passableLength } from './oneDriveStorage.js';

// The download and preview routes relay a stored file to the caller and
// used to copy the upstream Content-Length across. fetch has already
// decoded a compressed body by then, so for an encoded response that
// number is the size of bytes nobody is sending, and a caller that
// trusts it stops reading part way through the file without an error.

test('a plain upstream body keeps its length', () => {
  assert.equal(passableLength(new Headers({ 'content-length': '14591' })), '14591');
  assert.equal(
    passableLength(new Headers({ 'content-length': '14591', 'content-encoding': 'identity' })),
    '14591'
  );
});

test('a compressed upstream body gets no length, whatever the coding', () => {
  for (const coding of ['gzip', 'br', 'deflate', 'GZIP', ' gzip ']) {
    const h = new Headers({ 'content-length': '6572', 'content-encoding': coding });
    assert.equal(passableLength(h), null, coding);
  }
});

test('a missing or malformed length is not passed on', () => {
  assert.equal(passableLength(new Headers({})), null);
  assert.equal(passableLength(new Headers({ 'content-length': '' })), null);
  assert.equal(passableLength(new Headers({ 'content-length': '12, 12' })), null);
});
