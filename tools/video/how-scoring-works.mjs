#!/usr/bin/env node
/**
 * how-scoring-works.mjs — v2.10 (WP37, decision D1, audit L-3): records the "How scoring works" page as a 60–90 s WebM
 * with captions taken from the page's own text and no voice. A release asset: it is not in the app bundle and not in
 * git (tools/video/out/ is ignored); see docs/github-platform-releases.md for attaching it to a release.
 *
 *   node tools/video/how-scoring-works.mjs [baseURL] [--out tools/video/out/how-scoring-works.webm] [--smoke]
 *
 * baseURL serves the static build (apps/confluence/web/out), as for the acceptance run. The exchanges are the
 * acceptance run's deterministic mock (tools/e2e/exchange-mock.cjs); every other request is refused: no live network. Recorder: the pinned Playwright
 * (Chromium's screencast, VP8 WebM — no encoder is added, so no MP4).
 *
 * Captions: a first, unrecorded browser session completes the first run, loads the scan, opens the page and reads the
 * text of each section (heading and first lines, the worked example, the replay's verdicts) to plan the timing. The
 * recorded session then walks the page section by section, reads each text again from the filmed page and shows it in a
 * caption bar drawn on the page (burned into the video, so
 * any player shows it), timed by planCues; the same cues are written as a WebVTT sidecar (<out>.vtt) for players and
 * screen readers. --smoke records one caption for ~3 s (a quick check that the recorder works; the range is not checked).
 */
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { VIDEO_MAX_MS, VIDEO_MIN_MS, captionText, cueBudgetMs, planCues, toWebVtt, withPreroll } from "./captions.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const { mockExchanges } = require("../e2e/exchange-mock.cjs");

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const valueOf = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : null);
const BASE = args.find((a) => /^https?:\/\//.test(a)) ?? "http://127.0.0.1:8770/";
const SMOKE = flag("--smoke");
const OUT = resolve(valueOf("--out") ?? join(ROOT, "tools", "video", "out", SMOKE ? "how-scoring-works-smoke.webm" : "how-scoring-works.webm"));
const SIZE = { width: 1280, height: 720 };
/** Same browser settings for both sessions: English, UTC, US dollars shown (the display currency follows the locale); no
 *  service worker, so every request of the page passes the routes below. */
const BROWSER = { viewport: SIZE, locale: "en-US", timezoneId: "UTC", serviceWorkers: "block" };
/** The mock's crypto pairs only (its default list also holds the stablecoin, stock and FX fixtures the acceptance run needs). */
const TICKERS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "BNBUSDT", "ADAUSDT"].map((symbol, i) => ({ symbol, openPrice: "100", lastPrice: "101", quoteVolume: String(1e9 - i) }));
/** Caption length: about 20 characters a second at the cue lengths below. */
const CAPTION_MAX = 170;

/** The page's sections in reading order: where to scroll, what to read, and (replay) what to click first. */
const STEPS = [
  { at: '[data-testid="hsw-title"]', read: ['[data-testid="hsw-title"]', '[data-testid="hsw"] [data-section="intro"]'] },
  { at: '[data-section="closed"]', read: ['[data-section="closed"] h3', '[data-section="closed"] p'] },
  { at: '[data-section="indicators"]', read: ['[data-section="indicators"] h3', '[data-section="indicators"] p'] },
  { at: '[data-testid="hsw-gate"]', read: ['[data-testid="hsw-gate"]'] },
  { at: '[data-section="informational"]', read: ['[data-section="informational"] h3', '[data-section="informational"] p'] },
  { at: '[data-section="engine"]', read: ['[data-section="engine"] h3', '[data-section="engine"] p'] },
  { at: '[data-testid="hsw-v2"]', read: ['[data-testid="hsw-v2"]'] },
  { at: '[data-section="example"]', read: ['[data-section="example"] h3', '[data-testid="hsw-ex-candle"]'] },
  { at: '[data-testid="hsw-forming"]', read: ['[data-testid="hsw-forming"]'] },
  { at: '[data-testid="hsw-ex-score"]', read: ['[data-testid="hsw-ex-score"]', '[data-testid="hsw-ex-scan"]'] },
  { at: '[data-section="replay"]', click: '[data-testid="hsw-replay-run"]', read: ['[data-section="replay"] h3', '[data-testid="tour-replay-label"]', '[data-section="replay"] [data-verdict] h4, [data-section="replay"] [data-testid="tour-verdict"]'] },
  { at: '[data-section="never"]', read: ['[data-section="never"] h3', '[data-section="never"] p'] },
];

/**
 * No live network: every request that is not the static build is refused, then the acceptance mock answers the exchange
 * candles, tickers and depth (a later route wins in Playwright); WebSockets (the radar's liquidation streams) get no server.
 */
async function offline(ctx) {
  const origin = new URL(BASE).origin;
  await ctx.route((url) => url.origin !== origin, (route) => route.abort("blockedbyclient"));
  await ctx.routeWebSocket(/.*/, (ws) => ws.close());
  await mockExchanges(ctx, null, { tickers: TICKERS });
}

async function firstRunAndScan(page) {
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#wiz-title", { timeout: 30_000 });
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  await page.waitForSelector("#wiz-title", { state: "detached", timeout: 60_000 });
  await page.waitForSelector("header .rsl-brand-host .rsl-brand", { timeout: 60_000 });
  // The guided-tour offer follows the wizard: answered "Not now" when the app has one pending (as the acceptance helper).
  const pending = await page.evaluate(() => { try { return localStorage.getItem("ct-tour-v1"); } catch { return null; } });
  if (pending === "offer") {
    const offer = page.getByTestId("tour-offer");
    await offer.waitFor({ timeout: 60_000 });
    await page.getByTestId("tour-offer-later").click();
    await offer.waitFor({ state: "detached", timeout: 30_000 });
  }
  await waitScan(page);
}
async function waitScan(page) {
  await page.waitForFunction(() => document.querySelectorAll("main tbody tr button").length >= 4, null, { timeout: 60_000 });
  await page.waitForFunction(() => !document.querySelector('[data-testid="scan-progress"]'), null, { timeout: 60_000 }).catch(() => null);
}
async function openPage(page) {
  await page.getByRole("button", { name: "About", exact: true }).click();
  await page.getByTestId("hsw-open").click();
  await page.getByTestId("hsw").waitFor({ timeout: 15_000 });
  await page.getByTestId("hsw-example").waitFor({ timeout: 30_000 });
}
/** The text of a step, read from the rendered page (several selectors joined; the first element of each). */
async function readStep(page, step) {
  if (step.click) {
    await page.locator(step.click).click();
    await page.locator('[data-section="replay"] [data-verdict]').nth(1).waitFor({ timeout: 90_000 });
  }
  return page.evaluate((sels) => sels.map((sel, i) => {
    const all = [...document.querySelectorAll(sel)].map((e) => e.textContent.replace(/\s+/g, " ").trim()).filter(Boolean);
    // The replay's verdict boxes: "Trend FAIL · Mean reversion FAIL".
    if (i === 2 && sel.includes("[data-verdict]")) return all.reduce((out, x, j) => (j % 2 ? `${out} ${x}` : `${out}${j ? " · " : ""}${x}`), "");
    return all[0] ?? "";
  }).filter(Boolean).join(" — "), step.read);
}

const caption = (page, text) => page.evaluate((t) => {
  let bar = document.getElementById("rsl-video-caption");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "rsl-video-caption";
    bar.setAttribute("aria-hidden", "true");
    Object.assign(bar.style, { position: "fixed", left: "50%", bottom: "20px", transform: "translateX(-50%)", maxWidth: "88%", zIndex: "2147483647",
      background: "rgba(9,9,11,0.88)", color: "#fafafa", font: "600 20px/1.35 Inter, system-ui, sans-serif", padding: "10px 18px", borderRadius: "10px",
      textAlign: "center", boxShadow: "0 4px 18px rgba(0,0,0,0.35)", pointerEvents: "none" });
    document.body.appendChild(bar);
  }
  bar.textContent = t;
}, text);

async function main() {
  const browser = await chromium.launch();
  const steps = SMOKE ? STEPS.slice(0, 1) : STEPS;
  try {
    // 1. Unrecorded session: first run, the scan, and the text of every step as the page shows it.
    const setup = await browser.newContext(BROWSER);
    await offline(setup);
    const sp = await setup.newPage();
    await firstRunAndScan(sp);
    await openPage(sp);
    const texts = [];
    for (const step of steps) texts.push(captionText(await readStep(sp, step), CAPTION_MAX));
    if (texts.some((t) => !t)) throw new Error(`a step has no text: ${JSON.stringify(texts)}`);
    await sp.getByTestId("hsw-close").click();
    const state = await setup.storageState({ indexedDB: true });
    await setup.close();

    // 2. Recorded session, from the same browser state (no wizard on screen). The first caption (the page's title and
    //    intro) shows while the app loads its stored scan and opens the page; then each section gets its timed caption.
    const dir = mkdtempSync(join(tmpdir(), "rsl-video-"));
    const t0 = Date.now();
    const ctx = await browser.newContext({ ...BROWSER, storageState: state, recordVideo: { dir, size: SIZE } });
    await offline(ctx);
    const page = await ctx.newPage();
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body");
    const offsetMs = Date.now() - t0;
    await caption(page, texts[0]);
    // The scan finishes first (rows from storage are redrawn when it ends), so the page holds still while it is filmed.
    await waitScan(page);
    await openPage(page);
    // The replay is started now (a DOM click: no scrolling on film), so its verdicts are on the page when reached.
    const replay = steps.find((x) => x.click);
    if (replay) {
      await page.locator(replay.click).evaluate((el) => el.click());
      await page.locator('[data-section="replay"] [data-verdict]').nth(1).waitFor({ timeout: 90_000 });
    }
    // Room under the last section, so every section can scroll above the caption bar (this recording only).
    await page.getByTestId("hsw").evaluate((el) => { el.style.paddingBottom = "180px"; });
    const prerollMs = Date.now() - t0 - offsetMs;
    const cues = planCues(texts, SMOKE ? { totalMs: 3_000, smoke: true } : { totalMs: cueBudgetMs(Date.now() - t0), minMs: 4_500 });
    const start = Date.now();
    // Review m-6: each caption is read from the recorded page just before it is shown (the setup session's text only
    // sets the timing), so the burned-in numbers are the filmed ones even if a candle closed between the two sessions.
    const shown = [];
    for (let i = 0; i < steps.length; i++) {
      const live = captionText(await readStep(page, { ...steps[i], click: undefined }).catch(() => ""), CAPTION_MAX);
      shown.push(live || cues[i].text);
      await caption(page, shown[i]);
      await page.locator(steps[i].at).first().evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "start" })).catch(() => null);
      const wait = start + cues[i].end - Date.now();
      if (wait > 0) await page.waitForTimeout(wait);
    }
    const video = page.video();
    await ctx.close();
    const lengthMs = Date.now() - t0;
    mkdirSync(dirname(OUT), { recursive: true });
    await video.saveAs(OUT);
    await video.delete().catch(() => null);
    rmSync(dir, { recursive: true, force: true });
    const vtt = OUT.replace(/\.webm$/, "") + ".vtt";
    writeFileSync(vtt, toWebVtt(withPreroll(cues.map((c, i) => ({ ...c, text: shown[i] ?? c.text })), prerollMs), { offsetMs }));
    const ready = offsetMs + prerollMs;
    const bytes = statSync(OUT).size;
    console.log(`video: ${OUT}\n  ~${(lengthMs / 1000).toFixed(1)} s recorded (captions from ${(offsetMs / 1000).toFixed(1)} s, page open at ${(ready / 1000).toFixed(1)} s), ${(bytes / 1048576).toFixed(2)} MB, ${cues.length} captions\ncaptions: ${vtt}`);
    if (!SMOKE && (lengthMs < VIDEO_MIN_MS || lengthMs > VIDEO_MAX_MS)) throw new Error(`recorded ${lengthMs} ms, outside 60–90 s`);
    if (bytes < 1024) throw new Error("the video file is empty");
  } finally {
    await browser.close();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
