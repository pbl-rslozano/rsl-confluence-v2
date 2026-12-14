/**
 * captions.mjs — v2.10 (WP37, decision D1, audit L-3): the caption plan of the "How scoring works" video. Pure.
 *
 * The captions are the page's own text (its section headings and first lines, read from the rendered page by
 * how-scoring-works.mjs), shown one after another for 60–90 s in all: the time is shared by text length, with a floor
 * per cue so short headings stay readable. The same cues are burned into the video (an on-page caption bar the script
 * drives) and written as a WebVTT sidecar.
 */
export const VIDEO_MIN_MS = 60_000;
export const VIDEO_MAX_MS = 90_000;

/** Whitespace collapsed; cut at a word boundary under `max` characters, with "…". */
export function captionText(text, max = 220) {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const at = cut.lastIndexOf(" ");
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.—-]+$/, "")}…`;
}

/**
 * One cue per text, back to back from 0 to `totalMs`: each gets `minMs` plus a share of the rest by its length.
 * `smoke` lifts the 60–90 s range (a few-second dry run of the recorder only).
 */
export function planCues(texts, { totalMs = 75_000, minMs = 6_000, smoke = false } = {}) {
  if (!smoke && (totalMs < VIDEO_MIN_MS || totalMs > VIDEO_MAX_MS)) throw new Error(`a video of ${totalMs} ms is outside 60–90 s`);
  const items = texts.map((t) => captionText(t));
  const floor = smoke ? 0 : minMs;
  if (floor * items.length > totalMs) throw new Error(`${items.length} cues × ${floor} ms floor exceed ${totalMs} ms`);
  const weight = items.map((t) => Math.max(1, t.length));
  const sum = weight.reduce((a, b) => a + b, 0);
  const spare = totalMs - floor * items.length;
  const cues = [];
  let at = 0;
  items.forEach((text, i) => {
    const end = i === items.length - 1 ? totalMs : Math.round(at + floor + (spare * weight[i]) / sum);
    cues.push({ start: at, end, text });
    at = end;
  });
  return cues;
}

const stamp = (ms) => {
  const h = Math.floor(ms / 3_600_000), m = Math.floor((ms % 3_600_000) / 60_000), s = Math.floor((ms % 60_000) / 1000), f = ms % 1000;
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${p(h)}:${p(m)}:${p(s)}.${p(f, 3)}`;
};

/** A WebVTT file of the cues, shifted by `offsetMs` (the recording starts before the first caption). */
export function toWebVtt(cues, { offsetMs = 0 } = {}) {
  const body = cues.map((c, i) => `${i + 1}\n${stamp(c.start + offsetMs)} --> ${stamp(c.end + offsetMs)}\n${c.text.replace(/-->/g, "→")}\n`).join("\n");
  return `WEBVTT\n\n${body}`;
}

/** Most time the timed cues get; the rest of the 60–90 s window absorbs the app's loading time and the end of the recording. */
const CUES_MAX_MS = 76_000;
const VIDEO_TARGET_MS = VIDEO_MAX_MS - 5_000;

/** Time for the timed cues once the app has taken `elapsedMs` to load and open the page. */
export function cueBudgetMs(elapsedMs) {
  const budget = Math.min(CUES_MAX_MS, VIDEO_TARGET_MS - elapsedMs);
  if (budget < VIDEO_MIN_MS) throw new Error(`the app took ${elapsedMs} ms to load: too slow for a 60–90 s video`);
  return budget;
}

/** The first caption shows from the start, while the app loads (`prerollMs`); the timed cues follow it. */
export function withPreroll(cues, prerollMs) {
  return cues.map((c, i) => ({ start: i === 0 ? 0 : c.start + prerollMs, end: c.end + prerollMs, text: c.text }));
}
