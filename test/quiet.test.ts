import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Quiet, QUIET_MS } from '../src/client/quiet.ts';

test('recording stops after 30 seconds without a voice, not before', () => {
  const q = new Quiet(1000);
  assert.equal(q.over(1000 + QUIET_MS - 1), false);
  assert.equal(q.over(1000 + QUIET_MS), true);
});
test('a voice, a tap or a sample starts the count again; a blip of the room does not', () => {
  const q = new Quiet(0);
  for (let t = 20_000; t <= 20_300; t += 10) q.heard(true, t);
  q.heard(false, 20_320);
  assert.equal(q.over(50_299), false); assert.equal(q.over(50_300), true);
  q.alive(40_000); assert.equal(q.over(69_999), false);
  for (let t = 41_000; t < 70_000; t += 1000) { q.heard(true, t); q.heard(true, t + 50); q.heard(false, t + 66); }
  assert.equal(q.over(70_000), true);
});
