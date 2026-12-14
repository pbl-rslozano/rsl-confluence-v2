// captions.test.mjs — v2.10 (WP37): the "How scoring works" video's caption plan and WebVTT sidecar (pure; no browser).
// Run: node --test tools/video/captions.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { VIDEO_MAX_MS, VIDEO_MIN_MS, captionText, cueBudgetMs, planCues, toWebVtt, withPreroll } from "./captions.mjs";

test("a caption is the page's own text, whitespace-collapsed and cut at a word under the limit", () => {
  assert.equal(captionText("  1. Only closed\n candles   vote  "), "1. Only closed candles vote");
  const long = captionText("word ".repeat(100), 60);
  assert.ok(long.length <= 61 && long.endsWith("…") && !long.includes("  "), long);
  assert.equal(captionText(""), "");
});

test("cues fill 60–90 s: the time is shared by text length with a floor per cue, in page order", () => {
  const texts = ["How scoring works", "1. Only closed candles vote. " + "x".repeat(150), "2. 18 voting indicators", "5. A worked example " + "y".repeat(200)];
  const cues = planCues(texts, { totalMs: 75_000, minMs: 6_000 });
  assert.equal(cues.length, 4);
  assert.deepEqual(cues.map((c) => c.text), texts.map((t) => captionText(t)));
  assert.equal(cues[0].start, 0);
  for (let i = 1; i < cues.length; i++) assert.equal(cues[i].start, cues[i - 1].end);
  assert.equal(cues.at(-1).end, 75_000);
  assert.ok(cues.every((c) => c.end - c.start >= 6_000));
  assert.ok(cues[3].end - cues[3].start > cues[0].end - cues[0].start, "longer text, longer cue");
});

test("a plan outside 60–90 s is refused (the release asset must stay in that range)", () => {
  assert.equal(VIDEO_MIN_MS, 60_000);
  assert.equal(VIDEO_MAX_MS, 90_000);
  assert.throws(() => planCues(["a"], { totalMs: 30_000 }), /60–90 s/);
  assert.throws(() => planCues(["a"], { totalMs: 95_000 }), /60–90 s/);
  assert.throws(() => planCues(["a", "b"], { totalMs: 60_000, minMs: 40_000 }), /floor/);
  assert.doesNotThrow(() => planCues(["a"], { totalMs: 3_000, smoke: true }));
});

test("WebVTT: header, numbered cues, HH:MM:SS.mmm times, an offset for the setup before the first cue, no arrow in text", () => {
  const vtt = toWebVtt([{ start: 0, end: 6_500, text: "How scoring works" }, { start: 6_500, end: 3_725_010, text: "a --> b" }], { offsetMs: 1_200 });
  assert.equal(vtt, "WEBVTT\n\n1\n00:00:01.200 --> 00:00:07.700\nHow scoring works\n\n2\n00:00:07.700 --> 01:02:06.210\na → b\n");
});

test("the cue budget leaves the whole video in 60–90 s after the app's loading time, and refuses a load too slow for it", () => {
  assert.equal(cueBudgetMs(2_000), 76_000);
  assert.equal(cueBudgetMs(17_000), 68_000);
  assert.ok(17_000 + cueBudgetMs(17_000) <= VIDEO_MAX_MS - 4_000);
  assert.throws(() => cueBudgetMs(30_000), /too slow/);
});

test("the first caption also covers the loading time before the timed cues (pre-roll)", () => {
  const cues = withPreroll([{ start: 0, end: 5_000, text: "a" }, { start: 5_000, end: 9_000, text: "b" }], 3_000);
  assert.deepEqual(cues, [{ start: 0, end: 8_000, text: "a" }, { start: 8_000, end: 12_000, text: "b" }]);
});
