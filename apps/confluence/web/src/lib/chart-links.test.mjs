// chart-links — WP41 pure position helpers for linked chart panes.
// Run: node --experimental-strip-types --no-warnings --test src/lib/chart-links.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { detectInterval, firstIndexAtOrAfter, indexContaining, closeTimeAt, bucketOf, formingSpan, bandSpan, indexOfOpen } from "./chart-links.ts";

const H = 3_600_000;
const T0 = 1_700_000_000_000;
const times = Array.from({ length: 10 }, (_, i) => T0 + i * H);

test("detectInterval: median gap, ignores one missing candle, 0 when unknown", () => {
  assert.equal(detectInterval(times), H);
  const gap = [...times.slice(0, 5), ...times.slice(6)];
  assert.equal(detectInterval(gap), H);
  assert.equal(detectInterval([T0]), 0);
  assert.equal(detectInterval([]), 0);
});

test("firstIndexAtOrAfter", () => {
  assert.equal(firstIndexAtOrAfter(times, T0 - 1), 0);
  assert.equal(firstIndexAtOrAfter(times, T0 + H), 1);
  assert.equal(firstIndexAtOrAfter(times, T0 + H + 1), 2);
  assert.equal(firstIndexAtOrAfter(times, T0 + 99 * H), 10);
});

test("indexContaining: a close time maps to the candle that just closed (t-1 ms)", () => {
  const close3 = T0 + 3 * H; // close of candle 2
  assert.equal(indexContaining(times, H, close3 - 1), 2);
  assert.equal(indexContaining(times, H, T0), 0);
  assert.equal(indexContaining(times, H, T0 - 1), -1);
  assert.equal(indexContaining(times, H, T0 + 10 * H - 1), 9);
  assert.equal(indexContaining(times, H, T0 + 10 * H), -1); // past the newest candle
  const gap = [...times.slice(0, 5), ...times.slice(6)];
  assert.equal(indexContaining(gap, H, T0 + 5 * H + 10), -1); // inside the gap
  assert.equal(indexContaining(times, 0, T0 + 2 * H), 2); // unknown interval: exact only
  assert.equal(indexContaining(times, 0, T0 + 2 * H + 1), -1);
});

test("closeTimeAt", () => {
  assert.equal(closeTimeAt(times, H, 0), T0 + H);
  assert.equal(closeTimeAt(times, H, 10), null);
  assert.equal(closeTimeAt(times, 0, 0), null);
});

test("bucketOf maps a slice index to its drawn bucket", () => {
  const ends = [1, 3, 5, 7, 9]; // k = 2
  assert.equal(bucketOf(ends, 0), 0);
  assert.equal(bucketOf(ends, 1), 0);
  assert.equal(bucketOf(ends, 2), 1);
  assert.equal(bucketOf(ends, 9), 4);
  assert.equal(bucketOf(ends, 10), -1);
});

test("formingSpan: first open >= from to the newest candle", () => {
  assert.deepEqual(formingSpan(times, T0 + 6 * H), { i0: 6, i1: 9 });
  assert.deepEqual(formingSpan(times, T0 - 5 * H), { i0: 0, i1: 9 });
  assert.equal(formingSpan(times, T0 + 10 * H), null);
});

test("bandSpan: from..to, clamped, null outside the view", () => {
  assert.deepEqual(bandSpan(times, H, T0 + 2 * H, T0 + 5 * H + 5), { i0: 2, i1: 5 });
  assert.deepEqual(bandSpan(times, H, T0 - 9 * H, T0 + 3 * H), { i0: 0, i1: 3 });
  assert.deepEqual(bandSpan(times, H, T0 + 7 * H, T0 + 50 * H), { i0: 7, i1: 9 });
  assert.equal(bandSpan(times, H, T0 + 20 * H, T0 + 30 * H), null);
  assert.equal(bandSpan(times, H, T0 - 9 * H, T0 - 2 * H), null);
  assert.equal(bandSpan([], H, 0, 1), null);
});

test("indexOfOpen: exact open time only", () => {
  assert.equal(indexOfOpen(times, T0 + 4 * H), 4);
  assert.equal(indexOfOpen(times, T0 + 4 * H + 1), -1);
  assert.equal(indexOfOpen(times, T0 - H), -1);
});
