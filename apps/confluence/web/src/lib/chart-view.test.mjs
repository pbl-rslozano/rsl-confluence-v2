// Chart view window — v2.7 (plan WP14, acceptance CH-1, CH-3).
// Run: node --experimental-strip-types --no-warnings --test src/lib/chart-view.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { MIN_BARS, clampView, initialView, zoomView, panView, wheelZoomFactor, pinchZoomFactor, clampHover, viewLinkOf, linkedView, viewMoved } from "./chart-view.ts";

test("initial view shows the newest depth bars, or all when fewer", () => {
  assert.deepEqual(initialView(1000, 60), { end: 1000, count: 60 });
  assert.deepEqual(initialView(40, 60), { end: 40, count: 40 });
  assert.deepEqual(initialView(10, 60), { end: 10, count: 10 });
  assert.deepEqual(initialView(0, 60), { end: 0, count: 0 });
});

test("clamp keeps the window inside the series with at least MIN_BARS", () => {
  assert.deepEqual(clampView({ end: 5000, count: 5 }, 300), { end: 300, count: MIN_BARS });
  assert.deepEqual(clampView({ end: 3, count: 100 }, 300), { end: 100, count: 100 });
  assert.deepEqual(clampView({ end: NaN, count: NaN }, 300), { end: 300, count: 300 });
});

test("CH-3 zoom in at the right edge keeps the newest bar", () => {
  const v = zoomView({ end: 1000, count: 200 }, 1000, 2, 1);
  assert.deepEqual(v, { end: 1000, count: 100 });
});

test("CH-3 zoom is anchored: the bar under the cursor stays put", () => {
  const before = { end: 800, count: 200 }; // bars 600..800
  const anchor = 0.25; // bar 650
  const after = zoomView(before, 1000, 2, anchor); // 100 bars
  const barBefore = before.end - before.count + anchor * before.count;
  const barAfter = after.end - after.count + anchor * after.count;
  assert.equal(after.count, 100);
  assert.ok(Math.abs(barBefore - barAfter) <= 1, `${barBefore} vs ${barAfter}`);
});

test("CH-3 zoom out never exceeds the series and zoom in never below MIN_BARS", () => {
  assert.deepEqual(zoomView({ end: 1000, count: 900 }, 1000, 0.25, 0.5), { end: 1000, count: 1000 });
  assert.equal(zoomView({ end: 1000, count: 30 }, 1000, 10, 0.5).count, MIN_BARS);
  assert.deepEqual(zoomView({ end: 1000, count: 100 }, 1000, NaN, 0.5), { end: 1000, count: 100 });
});

test("pan moves the window and stops at both ends", () => {
  assert.deepEqual(panView({ end: 1000, count: 100 }, 1000, -50), { end: 950, count: 100 });
  assert.deepEqual(panView({ end: 150, count: 100 }, 1000, -500), { end: 100, count: 100 });
  assert.deepEqual(panView({ end: 950, count: 100 }, 1000, 500), { end: 1000, count: 100 });
});

test("wheel and pinch factors: spread/scroll-up zooms in, bounded", () => {
  assert.ok(wheelZoomFactor(-100) > 1);
  assert.ok(wheelZoomFactor(100) < 1);
  assert.equal(wheelZoomFactor(-10_000), wheelZoomFactor(-200));
  assert.ok(wheelZoomFactor(-3, 1) > 1); // line mode
  assert.equal(pinchZoomFactor(100, 200), 2);
  assert.equal(pinchZoomFactor(0, 200), 1);
});

test("CH-1 hover index is clamped when the window shrinks", () => {
  assert.equal(clampHover(900, 60), 59);
  assert.equal(clampHover(-3, 60), 0);
  assert.equal(clampHover(null, 60), null);
  assert.equal(clampHover(5, 0), null);
});

// v2.10 (WP42, K-Dense audit M-1, D8): synced zoom across linked panes of different timeframes (acceptance MTF-12).
const M15 = 900_000, H1 = 3_600_000, H4 = 4 * H1, D1 = 24 * H1;
const NEWEST = Date.UTC(2026, 11, 9, 10, 0); // close of the newest closed 15m / 1h candle
const opens = (n, ms, lastClose = Math.floor(NEWEST / ms) * ms) => Array.from({ length: n }, (_, i) => lastClose - (n - i) * ms);

test("WP42: a pane's link is the close time of its newest visible candle and its zoom factor against its own starting window", () => {
  const t15 = opens(1000, M15);
  assert.deepEqual(viewLinkOf(t15, M15, initialView(1000, 300), 300), { endTime: null, factor: 1 }, "at the newest candle: following (I-1)");
  const v = { end: 928, count: 240 };
  assert.deepEqual(viewLinkOf(t15, M15, v, 300), { endTime: t15[927] + M15, factor: 1.25 });
  assert.equal(viewLinkOf([], M15, { end: 0, count: 0 }, 300), null);
});

test("WP42: each other pane's right edge goes to the candle containing the same time; the factor applies to its own count", () => {
  const t15 = opens(1000, M15), t1h = opens(1000, H1), t4h = opens(1000, H4, Math.floor(NEWEST / H4) * H4), t1d = opens(150, D1, Math.floor(NEWEST / D1) * D1);
  const link = viewLinkOf(t15, M15, { end: 928, count: 240 }, 300); // 72 candles (18 h) back, zoomed in 1.25×
  const end15 = link.endTime; // 9 Dec 16:00 − 18 h = 8 Dec 16:00
  assert.equal(new Date(end15).toISOString(), "2026-12-08T16:00:00.000Z");
  const v1h = linkedView(t1h, link, 300);
  assert.equal(t1h[v1h.end - 1] <= end15 - 1 && end15 - 1 < t1h[v1h.end - 1] + H1, true, "1h: newest visible candle contains the time");
  assert.equal(v1h.count, 240);
  const v4h = linkedView(t4h, link, 300);
  assert.equal(new Date(t4h[v4h.end - 1]).toISOString(), "2026-12-08T12:00:00.000Z");
  assert.equal(v4h.count, 240);
  const v1d = linkedView(t1d, link, 300);
  assert.equal(new Date(t1d[v1d.end - 1]).toISOString(), "2026-12-08T00:00:00.000Z");
  assert.equal(v1d.count, 120, "a 150-candle pane starts at 150 and zooms to 150 / 1.25");
  // The source pane maps back onto itself.
  assert.deepEqual(linkedView(t15, link, 300), { end: 928, count: 240 });
});

test("WP42: synced views are clamped like any view (min 20 candles, inside the series)", () => {
  const t1h = opens(1000, H1), t1d = opens(150, D1, Math.floor(NEWEST / D1) * D1);
  assert.equal(linkedView(t1h, { endTime: NEWEST, factor: 100 }, 300).count, MIN_BARS);
  assert.deepEqual(linkedView(t1d, { endTime: NEWEST, factor: 0.5 }, 300), { end: 150, count: 150 }, "zoomed out past the series: all of it");
  // A time after the newest candle (still forming there): the newest candle; before the first: the oldest window.
  assert.deepEqual(linkedView(t1h, { endTime: NEWEST + 5 * H1, factor: 1 }, 300), { end: 1000, count: 300 });
  assert.deepEqual(linkedView(t1h, { endTime: t1h[0] - H1, factor: 1 }, 300), { end: 300, count: 300 });
  assert.deepEqual(linkedView([], { endTime: NEWEST, factor: 1 }, 300), { end: 0, count: 0 });
});

// WP42 fix wave (review I-1): a pane at its newest candle links as "following" (endTime null), so new candles keep
// appearing on every pane instead of all panes being pinned to the time of the owner's last gesture.
test("WP42 I-1: a view at the right edge links as following; a following link puts every pane at its own newest candle", () => {
  const t15 = opens(1000, M15), t1h = opens(1000, H1);
  const zoomed = zoomView(initialView(1000, 300), 1000, 1.25, 1); // = at the right edge
  assert.deepEqual(viewLinkOf(t15, M15, zoomed, 300), { endTime: null, factor: 1.25 });
  assert.deepEqual(linkedView(t1h, { endTime: null, factor: 1.25 }, 300), { end: 1000, count: 240 });
  // A new 15m candle arrives (1001 candles): the following link still maps to the newest one.
  const t15b = opens(1001, M15, Math.floor(NEWEST / M15) * M15 + M15);
  assert.deepEqual(linkedView(t15b, { endTime: null, factor: 1.25 }, 300), { end: 1001, count: 240 });
  // Panned back: a fixed time, as before.
  assert.equal(viewLinkOf(t15, M15, { end: 990, count: 240 }, 300).endTime, t15[989] + M15);
});

// WP42 fix wave (review I-2): only a gesture that changes the (clamped) view is the owner's move.
test("WP42 I-2: viewMoved — a no-op pan or zoom (clamped) is not a move", () => {
  const v = { end: 1000, count: MIN_BARS };
  assert.equal(viewMoved(v, zoomView(v, 1000, 1.25, 1), 1000), false, "zoom in at MIN_BARS");
  assert.equal(viewMoved({ end: 1000, count: 300 }, panView({ end: 1000, count: 300 }, 1000, 30), 1000), false, "pan right at the right edge");
  assert.equal(viewMoved({ end: 1000, count: 1000 }, zoomView({ end: 1000, count: 1000 }, 1000, 0.8, 1), 1000), false, "zoom out with every bar shown");
  assert.equal(viewMoved({ end: 1000, count: 300 }, panView({ end: 1000, count: 300 }, 1000, -30), 1000), true);
  assert.equal(viewMoved({ end: 1000, count: 300 }, zoomView({ end: 1000, count: 300 }, 1000, 1.25, 1), 1000), true);
});
