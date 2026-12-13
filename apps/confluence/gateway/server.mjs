/**
 * Confluence private API gateway — localhost credential broker.
 *
 * Build 1.9 hardening:
 *   - Requests with NO Origin header are rejected. Previously they were
 *     allowed, so any local process (another app, a compromised dependency, a
 *     malicious editor extension) could enumerate GET /profiles and learn which
 *     exchange accounts were connected and what permissions they carried.
 *   - Host header is validated as a second layer against DNS rebinding.
 *   - Every route requires a per-session bearer token printed at startup.
 *   - POST /connect is rate limited.
 *   - Credentials are cleared on crash as well as on clean shutdown.
 *
 * It still exposes NO order-placement, withdrawal, transfer, or liquidation
 * endpoint. That boundary is deliberate and should hold until the signal engine
 * has demonstrated an edge net of costs against a recorded ledger.
 */
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { writeJsonAtomic } from "../recorder/src/store.mjs";
import { createServer } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { REFUSAL_MESSAGE, createProfile, profileAllowed, verifyCredentials } from "./exchange-auth.mjs";
import { createProviderProfile, isBucketProvider, validateProviderCredentials, verifyProvider } from "./provider-auth.mjs";
import { BACKUP_FILE_RE, BACKUP_MAX_BYTES, BUCKET_FAILED, getBackup, listBackups, putBackup } from "./backup-store.mjs";
import { createEtfFlowCache, createWhaleStream } from "./provider-data.mjs";

const HOST = "127.0.0.1";
const PORT = Number.parseInt(process.env.CONFLUENCE_GATEWAY_PORT || "8787", 10);
const MAX_BODY_BYTES = 32 * 1024; // every route but the backup upload
const REFUSE_DRAIN_BYTES = BACKUP_MAX_BYTES + 1024 * 1024; // an early refusal discards at most this much of an unwanted body
const TAURI_ORIGINS = new Set(["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"]);
const ALLOWED_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** Per-session token. Regenerated on every start; never persisted. */
const SESSION_TOKEN = process.env.CONFLUENCE_GATEWAY_TOKEN || randomUUID();

const profiles = new Map();
/** Data-provider keys (Whale Alert, CoinGlass) and backup-bucket keys (B2, R2): a separate kind from exchange keys, held in memory only. */
const providerProfiles = new Map();
/** One Whale Alert stream per distinct key (the provider allows 2 connections per key), and the 1 h ETF-flow cache. */
const whaleStreams = new Map();
const etfFlowCache = createEtfFlowCache();

/** The newest connected profile of a provider, or null. Map order is connection order. */
function newestProvider(provider) {
  let found = null;
  for (const entry of providerProfiles.values()) if (entry.provider === provider) found = entry;
  return found;
}

function closeWhaleStreamIfUnused(apiKey) {
  if (!apiKey) return;
  for (const entry of providerProfiles.values()) {
    if (entry.provider === "whale-alert" && entry.credentials?.apiKey === apiKey) return;
  }
  whaleStreams.get(apiKey)?.close();
  whaleStreams.delete(apiKey);
}
const recorderDir = process.env.CONFLUENCE_RECORDER_DIR ? realpathSync(process.env.CONFLUENCE_RECORDER_DIR) : null;

/* ---------------------------------------------------------------- *
 *  Rate limiting — fixed window on credential-testing attempts.
 * ---------------------------------------------------------------- */
const CONNECT_WINDOW_MS = 15 * 60_000;
const CONNECT_MAX_ATTEMPTS = 5;
let connectWindowStart = Date.now();
let connectAttempts = 0;

function rateLimitConnect() {
  const now = Date.now();
  if (now - connectWindowStart > CONNECT_WINDOW_MS) {
    connectWindowStart = now;
    connectAttempts = 0;
  }
  connectAttempts += 1;
  if (connectAttempts > CONNECT_MAX_ATTEMPTS) {
    const waitMin = Math.ceil((CONNECT_WINDOW_MS - (now - connectWindowStart)) / 60_000);
    throw new Error(`Too many credential tests. Try again in ${waitMin} minute(s).`);
  }
}

/* ---------------------------------------------------------------- *
 *  Origin / Host / token checks
 * ---------------------------------------------------------------- */
function allowedOrigin(origin) {
  // No Origin means the request did not come from a browser page we trust.
  // Browsers always attach Origin to cross-origin and non-GET requests, so
  // rejecting here costs nothing legitimate and closes local-process access.
  if (!origin) return false;
  if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(origin)) return true;
  // v2.1: the Tauri desktop shell has a real, app-specific origin (Electron's file:// sent
  // "null", which is refused). tauri://localhost = macOS/Linux, http(s)://tauri.localhost = Windows.
  if (TAURI_ORIGINS.has(origin)) return true;
  return Boolean(process.env.CONFLUENCE_ALLOWED_ORIGIN) && process.env.CONFLUENCE_ALLOWED_ORIGIN === origin;
}

function allowedHost(hostHeader) {
  const host = String(hostHeader || "").split(":")[0];
  return ALLOWED_HOSTS.has(host);
}

function tokenMatches(authorization) {
  const provided = String(authorization || "").replace(/^Bearer\s+/i, "");
  if (provided.length !== SESSION_TOKEN.length) return false;
  try {
    return timingSafeEqual(Buffer.from(provided), Buffer.from(SESSION_TOKEN));
  } catch {
    return false;
  }
}

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin || "http://127.0.0.1",
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Cache-Control": "no-store",
    Vary: "Origin",
  };
}

function sendJson(response, status, payload, origin, extraHeaders = {}) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...corsHeaders(origin), ...extraHeaders });
  response.end(JSON.stringify(payload));
}

function sendText(response, status, text, origin) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...corsHeaders(origin) });
  response.end(text);
}

/**
 * Reads a raw body of at most `limit` bytes, or returns null when it is larger (counted as it streams, so a chunked body
 * is caught too). Bytes past the limit are dropped, not kept; the read stops and the socket is destroyed once the
 * body is more than a megabyte over, so one request holds at most about `limit` bytes.
 */
async function readBytes(request, limit) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit + 1024 * 1024) { request.destroy(); return null; }
    if (size <= limit) chunks.push(chunk);
  }
  return size > limit ? null : Buffer.concat(chunks);
}

/**
 * Refuses a request whose body has not been read. The body is discarded (never buffered) up to REFUSE_DRAIN_BYTES and
 * the answer is sent once it has all arrived, so the client receives this answer and not a connection reset: Node closes
 * a `Connection: close` socket as soon as the answer is sent, and a 20 MB upload still being written then fails with
 * EPIPE / "fetch failed" (final review M-8). A request without a body is answered at once. A client that sends more
 * than the budget is answered and cut off.
 */
function refuseUnread(request, response, status, payload, origin) {
  const declared = Number(request.headers["content-length"]);
  const hasBody = (Number.isFinite(declared) && declared > 0) || request.headers["transfer-encoding"] !== undefined;
  if (!hasBody || request.readableEnded) {
    sendJson(response, status, payload, origin);
    return;
  }
  let drained = 0;
  let answered = false;
  const answer = () => {
    if (answered) return;
    answered = true;
    sendJson(response, status, payload, origin);
  };
  request.on("data", (chunk) => {
    drained += chunk.length;
    if (drained >= REFUSE_DRAIN_BYTES) { answer(); request.destroy(); }
  });
  request.on("end", answer);
  request.on("error", () => {});
}

/** The credentials of a connected bucket key by profile id; null for an unknown id or a non-bucket profile. */
function bucketCredentials(id) {
  const entry = typeof id === "string" ? providerProfiles.get(id) : null;
  return entry && isBucketProvider(entry.provider) && entry.credentials?.secretAccessKey ? entry.credentials : null;
}

/** /backup/*: every failure becomes a fixed message, never upstream text, a URL or a key. */
async function handleBackup(request, response, url, origin) {
  const route = `${request.method} ${url.pathname}`;
  if (route === "POST /backup/upload") {
    // Cheap refusals first, from the query string and Content-Length, so a bad request never costs a 20 MB read.
    const declared = Number(request.headers["content-length"]);
    if (Number.isFinite(declared) && declared > BACKUP_MAX_BYTES) { refuseUnread(request, response, 413, { error: "Backup is larger than 20 MB." }, origin); return true; }
    const creds = bucketCredentials(url.searchParams.get("profile"));
    if (!creds) { refuseUnread(request, response, 409, { error: "No backup bucket key is connected." }, origin); return true; }
    const name = url.searchParams.get("name");
    if (!BACKUP_FILE_RE.test(name ?? "")) { refuseUnread(request, response, 400, { error: "Invalid backup name." }, origin); return true; }
    const body = await readBytes(request, BACKUP_MAX_BYTES);
    if (!body) { sendJson(response, 413, { error: "Backup is larger than 20 MB." }, origin); return true; }
    try {
      sendJson(response, 200, await putBackup(creds, name, body), origin);
    } catch {
      sendJson(response, 502, { error: BUCKET_FAILED }, origin);
    }
    return true;
  }
  if (route === "GET /backup/list" || route === "GET /backup/download") {
    const creds = bucketCredentials(url.searchParams.get("profile"));
    if (!creds) { sendJson(response, 409, { error: "No backup bucket key is connected." }, origin); return true; }
    const name = url.searchParams.get("name");
    if (url.pathname === "/backup/download" && !BACKUP_FILE_RE.test(name ?? "")) { sendJson(response, 400, { error: "Invalid backup name." }, origin); return true; }
    try {
      if (url.pathname === "/backup/list") sendJson(response, 200, { files: await listBackups(creds) }, origin);
      else sendText(response, 200, await getBackup(creds, name), origin);
    } catch {
      sendJson(response, 502, { error: BUCKET_FAILED }, origin);
    }
    return true;
  }
  return false;
}

async function readJson(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error("Request is too large.");
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

/**
 * workspace-rules.json for the recorder. Version 1: score-crossing and rank-rise rules. Version 2 (v2.9 WP36; accepted here
 * since v2.10 WP42): also the app's alert rules (`rules`, `strategy`, `regime`, as alertDeployment writes them). Their logic
 * is passed through as data: the recorder rebuilds each one with the app's own library and refuses any whose id does not
 * match it. Nothing here is an order; the channel only says where the recorder writes or sends the alert.
 */
const V2_KINDS = ["rules", "strategy", "regime"];
const ALERT_CHANNELS = ["inbox", "telegram", "webhook"];
const isPlainObject = (x) => !!x && typeof x === "object" && !Array.isArray(x);
function validateRecorderRules(value) {
  const version = value?.version;
  if ((version !== 1 && version !== 2) || !Array.isArray(value.rules) || value.rules.length > (version === 2 ? 50 : 20)) throw new Error("Invalid recorder rule file.");
  // Recorder rules scan public market data only (v2.8 WP26: OKX, Coinbase and Upbit are keyless; no private profile exists for them;
  // 28 Nov 2026: Gate.io likewise).
  const sources = ["binance", "bybit-spot", "bybit-perp", "bitget", "bitget-perp", "okx", "okx-perp", "coinbase", "upbit", "gate"];
  const timeframes = ["1m", "5m", "15m", "1h", "2h", "4h", "6h", "8h", "12h", "1d", "2d", "4d", "1w", "1M"];
  const ids = new Set();
  const pairsOk = (symbols, min) => Array.isArray(symbols) && symbols.length >= min && symbols.length <= 200 &&
    symbols.every((symbol) => typeof symbol === "string" && /^[A-Z0-9]{2,30}$/.test(symbol));
  const rules = value.rules.map((rule) => {
    if (typeof rule?.id !== "string" || !/^[\w-]{1,80}$/.test(rule.id) || ids.has(rule.id) ||
        !sources.includes(rule.source) || !timeframes.includes(rule.timeframe)) throw new Error("Invalid recorder rule.");
    ids.add(rule.id);
    if (V2_KINDS.includes(rule.kind)) {
      if (version !== 2 || typeof rule.name !== "string" || rule.name.length > 60 || !ALERT_CHANNELS.includes(rule.channel) || !pairsOk(rule.symbols, 0) ||
          (rule.kind === "rules" ? !isPlainObject(rule.rules) || rule.strategy !== undefined
            : rule.kind === "strategy" ? !isPlainObject(rule.strategy) || rule.rules !== undefined
            : rule.symbols.length !== 1 || rule.rules !== undefined || rule.strategy !== undefined)) {
        throw new Error("Invalid recorder rule.");
      }
      return { id: rule.id, kind: rule.kind, name: rule.name, source: rule.source, timeframe: rule.timeframe, symbols: [...new Set(rule.symbols)], channel: rule.channel,
        ...(rule.kind === "rules" ? { rules: rule.rules } : {}), ...(rule.kind === "strategy" ? { strategy: rule.strategy } : {}) };
    }
    const rankRule = rule.kind === "rank-rise";
    if (!pairsOk(rule.symbols, 1) ||
        (rankRule ? rule.timeframe === "1M" || !Number.isInteger(rule.threshold) || rule.threshold < 1 || rule.threshold > 299
          : (rule.kind !== undefined && rule.kind !== "score-crossing") || !Number.isFinite(rule.threshold) || rule.threshold < -100 || rule.threshold > 100)) {
      throw new Error("Invalid recorder rule.");
    }
    return { id: rule.id, source: rule.source, timeframe: rule.timeframe, symbols: [...new Set(rule.symbols)], threshold: rule.threshold, ...(rule.kind ? { kind: rule.kind } : {}) };
  });
  return { version, revision: new Date().toISOString(), rules };
}

function readRecorderFile(name, fallback) {
  const path = join(recorderDir, name);
  try {
    const file = lstatSync(path);
    if (!file.isFile() || file.size > 5_000_000) throw new Error("Invalid recorder file.");
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return fallback;
    throw error;
  }
}

function validateCredentials(value) {
  if (!value || typeof value !== "object") throw new Error("Invalid credential payload.");
  if (!["binance", "bybit", "bitget"].includes(value.provider)) throw new Error("Unsupported exchange provider.");
  if (!["testnet", "mainnet"].includes(value.environment)) throw new Error("Invalid environment.");
  if (value.provider === "bitget" && value.environment !== "mainnet") {
    throw new Error("Bitget credential testing supports mainnet only in this build.");
  }
  for (const field of ["apiKey", "apiSecret"]) {
    if (typeof value[field] !== "string" || value[field].trim().length < 4 || value[field].length > 512) {
      throw new Error(`Invalid ${field}.`);
    }
  }
  if (value.provider === "bitget" && (typeof value.passphrase !== "string" || value.passphrase.length < 1 || value.passphrase.length > 256)) {
    throw new Error("Bitget passphrase is required.");
  }
  return {
    provider: value.provider,
    environment: value.environment,
    label: typeof value.label === "string" && value.label.trim() ? value.label.trim().slice(0, 80) : `${value.provider} profile`,
    apiKey: value.apiKey.trim(),
    apiSecret: value.apiSecret.trim(),
    passphrase: typeof value.passphrase === "string" ? value.passphrase : "",
  };
}

const server = createServer(async (request, response) => {
  const origin = request.headers.origin || "";

  // Final review M-8: these refusals come before any body is read, so they drain it (bounded) like the /backup/upload
  // refusals; a client in the middle of a 20 MB upload then sees the 401/403 and not a reset.
  if (!allowedHost(request.headers.host)) {
    refuseUnread(request, response, 403, { error: "Invalid Host header." }, origin);
    return;
  }
  if (!allowedOrigin(origin)) {
    refuseUnread(request, response, 403, { error: "Origin is not allowed by the local gateway." }, origin);
    return;
  }
  if (request.method === "OPTIONS") {
    response.writeHead(204, corsHeaders(origin));
    response.end();
    return;
  }
  if (!tokenMatches(request.headers.authorization)) {
    refuseUnread(request, response, 401, { error: "Missing or invalid gateway token. Copy it from the gateway console." }, origin);
    return;
  }

  const url = new URL(request.url || "/", `http://${HOST}:${PORT}`);
  try {
    if (recorderDir && request.method === "GET" && url.pathname === "/recorder/inbox") {
      sendJson(response, 200, readRecorderFile("workspace-inbox.json", { version: 1, events: [] }), origin);
      return;
    }
    if (recorderDir && request.method === "POST" && url.pathname === "/recorder/rules") {
      const incoming = validateRecorderRules(await readJson(request));
      const stored = validateRecorderRules(readRecorderFile("workspace-rules.json", { version: 1, rules: [] }));
      // v2.10 (review m-7): a v2 upload is the app's full set of switched-on alert rules, so it replaces the stored v2
      // rules (a file can no longer lock itself at 50 ids); score-crossing and rank-rise rules are kept and merged by id.
      const kept = incoming.version === 2 ? stored.rules.filter((rule) => !V2_KINDS.includes(rule.kind)) : stored.rules;
      const merged = new Map([...kept, ...incoming.rules].map((rule) => [rule.id, rule]));
      // v2.10 (WP42): the merged file keeps the higher version, so a v1 upload never downgrades a v2 file.
      const version = Math.max(stored.version, incoming.version);
      // Fix round 2 (N-4): a full file is refused with the counts, not the generic message (score rules are never pruned).
      const limit = version === 2 ? 50 : 20;
      if (merged.size > limit) {
        const alerts = [...merged.values()].filter((rule) => V2_KINDS.includes(rule.kind)).length;
        throw new Error(`The recorder rule file would hold ${merged.size} rules (${alerts} alert rules, ${merged.size - alerts} score rules); the limit is ${limit}. ` +
          "Remove some from workspace-rules.json, or upload the app's version 2 export (it replaces the stored alert rules).");
      }
      const deployment = validateRecorderRules({ version, rules: [...merged.values()] });
      writeJsonAtomic(join(recorderDir, "workspace-rules.json"), deployment);
      // What a v2 upload replaced: stored alert-rule ids it updated, those it removed, and the score rules kept.
      const incomingIds = new Set(incoming.rules.map((rule) => rule.id));
      const storedV2 = stored.rules.filter((rule) => V2_KINDS.includes(rule.kind)).map((rule) => rule.id);
      sendJson(response, 200, incoming.version === 2
        ? { revision: deployment.revision, replaced: storedV2.filter((id) => incomingIds.has(id)), dropped: storedV2.filter((id) => !incomingIds.has(id)), kept: kept.length }
        : { revision: deployment.revision }, origin);
      return;
    }

    if (url.pathname.startsWith("/backup/") && await handleBackup(request, response, url, origin)) return;

    if (request.method === "GET" && url.pathname === "/health") {
      sendJson(response, 200, { ok: true, service: "confluence-private-api-gateway", profiles: profiles.size, providers: providerProfiles.size }, origin);
      return;
    }

    if (request.method === "GET" && url.pathname === "/profiles") {
      sendJson(response, 200, { profiles: [...profiles.values()].map(({ credentials: _credentials, ...profile }) => profile) }, origin);
      return;
    }

    if (request.method === "POST" && url.pathname === "/connect") {
      rateLimitConnect();
      const credentials = validateCredentials(await readJson(request));
      const verification = await verifyCredentials(credentials);
      if (!profileAllowed(credentials, verification).ok) throw new Error(REFUSAL_MESSAGE);
      const profile = createProfile(credentials, verification);
      profiles.set(profile.id, { ...profile, credentials });
      sendJson(response, 200, { profile }, origin);
      return;
    }

    if (request.method === "GET" && url.pathname === "/providers") {
      sendJson(response, 200, { profiles: [...providerProfiles.values()].map(({ credentials: _credentials, ...profile }) => profile) }, origin);
      return;
    }

    if (request.method === "POST" && url.pathname === "/providers/connect") {
      rateLimitConnect(); // shares the 5-per-15-minutes window with /connect
      const credentials = validateProviderCredentials(await readJson(request));
      await verifyProvider(credentials);
      const profile = createProviderProfile(credentials);
      providerProfiles.set(profile.id, { ...profile, credentials });
      if (credentials.provider === "whale-alert") { // a re-added key starts a fresh stream, never the rejected one
        whaleStreams.get(credentials.apiKey)?.close();
        whaleStreams.delete(credentials.apiKey);
      }
      sendJson(response, 200, { profile }, origin);
      return;
    }

    if (request.method === "GET" && url.pathname === "/providers/etf-flows") {
      const entry = newestProvider("coinglass");
      if (!entry) {
        sendJson(response, 409, { error: "No ETF-flow provider key is connected." }, origin);
        return;
      }
      let live;
      try {
        live = await etfFlowCache.get(entry.id, entry.credentials.apiKey);
      } catch {
        sendJson(response, 502, { error: "ETF flows unavailable." }, origin);
        return;
      }
      sendJson(response, 200, live, origin);
      return;
    }

    if (request.method === "GET" && url.pathname === "/providers/whale-alerts") {
      const entry = newestProvider("whale-alert");
      if (!entry) {
        sendJson(response, 409, { error: "No large-transfer provider key is connected." }, origin);
        return;
      }
      const apiKey = entry.credentials.apiKey;
      let stream = whaleStreams.get(apiKey);
      if (!stream) {
        stream = createWhaleStream({ apiKey });
        whaleStreams.set(apiKey, stream);
      }
      sendJson(response, 200, stream.poll(Number(url.searchParams.get("min"))), origin);
      return;
    }

    const providerMatch = url.pathname.match(/^\/providers\/([0-9a-f-]+)$/i);
    if (request.method === "DELETE" && providerMatch) {
      const entry = providerMatch[1] && providerProfiles.get(providerMatch[1]);
      const apiKey = entry?.provider === "whale-alert" ? entry.credentials?.apiKey : "";
      if (entry?.credentials) { entry.credentials.apiKey = ""; entry.credentials.accessKeyId = ""; entry.credentials.secretAccessKey = ""; }
      const removed = providerProfiles.delete(providerMatch[1]);
      etfFlowCache.delete(providerMatch[1]);
      closeWhaleStreamIfUnused(apiKey);
      sendJson(response, removed ? 200 : 404, removed ? { ok: true } : { error: "Profile not found." }, origin);
      return;
    }

    const profileMatch = url.pathname.match(/^\/profiles\/([0-9a-f-]+)$/i);
    if (request.method === "DELETE" && profileMatch) {
      const removed = profiles.delete(profileMatch[1]);
      sendJson(response, removed ? 200 : 404, removed ? { ok: true } : { error: "Profile not found." }, origin);
      return;
    }

    sendJson(response, 404, { error: "Route not found." }, origin);
  } catch (reason) {
    const message = reason instanceof SyntaxError
      ? "Invalid JSON payload."
      : reason instanceof Error
        ? reason.message
        : "Gateway request failed.";
    sendJson(response, 400, { error: message }, origin);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Confluence private API gateway listening on http://${HOST}:${PORT}`);
  console.log("");
  console.log(`  Gateway token: ${SESSION_TOKEN}`);
  console.log("  Paste this into the Private API dialog. It changes on every restart.");
  console.log("");
  console.log("Credentials are held in memory only. No trading endpoints are enabled.");
});

function closeAllProviderStreams() {
  for (const stream of whaleStreams.values()) stream.close();
  whaleStreams.clear();
  etfFlowCache.clear();
}

function clearSecrets() {
  for (const entry of providerProfiles.values()) {
    if (entry.credentials) { entry.credentials.apiKey = ""; entry.credentials.accessKeyId = ""; entry.credentials.secretAccessKey = ""; }
  }
  providerProfiles.clear();
  closeAllProviderStreams();
  for (const entry of profiles.values()) {
    if (entry.credentials) {
      entry.credentials.apiKey = "";
      entry.credentials.apiSecret = "";
      entry.credentials.passphrase = "";
    }
  }
  profiles.clear();
}

function shutdown() {
  clearSecrets();
  server.close(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
// A crash must not leave plaintext secrets in a core dump.
process.on("uncaughtException", (error) => {
  clearSecrets();
  console.error("Gateway crashed; credentials cleared.", error);
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  clearSecrets();
  console.error("Gateway unhandled rejection; credentials cleared.", reason);
  process.exit(1);
});
