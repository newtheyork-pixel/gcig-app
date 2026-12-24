import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPER_ADMIN_EMAIL = 'owner@example.com';
process.env.OUTREACH_CC = 'officer@example.com, owner@example.com';
const { ccFor, sendAs } = await import('./gmail.js');

const letter = { from: 'club@example.com', to: 'expert@example.org' };

test('an ordinary letter copies the club, as it always has', () => {
  assert.deepEqual(ccFor({ ...letter, privateWork: false }), ['officer@example.com', 'owner@example.com']);
});

test('a letter on private work copies nobody in the club but the owner', () => {
  assert.deepEqual(ccFor({ ...letter, privateWork: true }), ['owner@example.com']);
  // Nor by way of an older thread, while the people they brought in stay on.
  assert.deepEqual(
    ccFor({ ...letter, privateWork: true, extraCc: ['The Officer <Officer@Example.com>', 'Assistant <pa@example.org>'] }),
    ['owner@example.com', 'Assistant <pa@example.org>'],
  );
});

test('a sender that does not say whether the work is private sends nothing', async () => {
  await assert.rejects(sendAs(1, { to: 'a@example.org', subject: 's', body: 'b' }), /private work/);
});
