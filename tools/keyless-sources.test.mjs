// Tests for release check R20 (tools/checks/keyless-sources.mjs) — v2.8 (WP26): the path scan covers every
// relayed host (Coins.ph and Upbit), the OKX module is a public-source module, and no new source carries a
// private-API profile.
//   node --test tools/keyless-sources.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkKeylessSources, ROOT } from "./checks/keyless-sources.mjs";

const LIB = "apps/confluence/web/src/lib";
const FILES = [`${LIB}/coinsph.ts`, `${LIB}/public-hosts.ts`, `${LIB}/native-relay.ts`, `${LIB}/okx.ts`, `${LIB}/coinbase.ts`, `${LIB}/upbit.ts`, `${LIB}/gate.ts`, `${LIB}/market-client.ts`, `${LIB}/private-api.ts`];

function withFixture(files, fn) {
  const dir = mkdtempSync(join(tmpdir(), "r20-"));
  try {
    for (const f of FILES) { mkdirSync(dirname(join(dir, f)), { recursive: true }); cpSync(join(ROOT, f), join(dir, f)); }
    for (const [p, src] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), src); }
    return fn(checkKeylessSources(dir), dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("R20 passes on the current tree", () => {
  const r = checkKeylessSources();
  assert.deepEqual(r.findings, []);
});

test("R20 passes on the fixture copy (baseline)", () => withFixture({}, (r) => assert.deepEqual(r.findings, [])));

const UPBIT_BAD = {
  "template after the proxy prefix": "fetch(`${UPBIT_PROXY_PREFIX}/v1/orders?state=wait`)",
  "template after the origin": "fetch(`${UPBIT_ORIGIN}/v1/accounts`)",
  "plain string": 'relayGet(rule, prefix, "/v1/withdraws/krw")',
  "single-quoted": "get('/v1/deposits')",
  "an unlisted public path": 'get("/v1/status/wallet")',
  "a near miss of a listed path": 'get("/v1/tickerx")',
  // fix round 1 (review minor 1): a full URL literal
  "full URL literal": 'fetch("https://api.upbit.com/v1/api_keys")',
  "full URL in a template": "fetch(`https://api.upbit.com/v1/orders?state=${s}`)",
};
for (const [name, src] of Object.entries(UPBIT_BAD)) {
  test(`R20 flags an Upbit path outside UPBIT_READ_PATHS: ${name}`, () =>
    withFixture({ [`${LIB}/bad-upbit.ts`]: `export const x = () => ${src};\n` }, (r) => {
      assert.equal(r.ok, false);
      assert.ok(r.findings.some((f) => f.startsWith(`${LIB}/bad-upbit.ts: Upbit path /v1/`) && f.endsWith("outside the read allowlist")), r.findings.join("\n"));
    }));
}

test("R20 allows the Upbit read paths, including a template under the candles prefix", () =>
  withFixture({
    [`${LIB}/good-upbit.ts`]: [
      'get("/v1/market/all")', 'get("/v1/ticker/all?quote_currencies=KRW")', 'get("/v1/ticker?markets=KRW-BTC")',
      'get("/v1/orderbook?markets=KRW-BTC")', "get(`/v1/candles/minutes/240?market=${m}`)", "get(`/v1/candles/${unit}?market=${m}`)",
      "get(`${UPBIT_PROXY_PREFIX}/v1/candles/days?market=KRW-BTC`)", 'fetch("https://api.upbit.com/v1/ticker?markets=KRW-BTC")',
    ].map((l) => `export const a${Math.random().toString(36).slice(2)} = () => ${l};`).join("\n"),
  }, (r) => assert.deepEqual(r.findings, [])));

test("R20 still flags a Coins.ph path outside its allowlist", () =>
  withFixture({ [`${LIB}/bad-coinsph.ts`]: 'export const x = "/openapi/v1/order";\n' }, (r) =>
    assert.ok(r.findings.some((f) => f === `${LIB}/bad-coinsph.ts: Coins.ph path /openapi/v1/order outside the read allowlist`), r.findings.join("\n"))));

test("R20 ignores Upbit-looking paths in test files and comments", () =>
  withFixture({
    [`${LIB}/x.test.mjs`]: 'get("/v1/accounts")\n',
    [`${LIB}/commented.ts`]: '// relayGet(rule, p, "/v1/orders")\n/* "/v1/accounts" */\nexport const y = 1;\n',
  }, (r) => assert.deepEqual(r.findings, [])));

test("R20 flags a privateApi profile on a new source", () =>
  withFixture({}, (r0, dir) => {
    const p = join(dir, `${LIB}/market-client.ts`);
    writeFileSync(p, readFileSync(p, "utf8").replace('label: "OKX Perpetual",', 'label: "OKX Perpetual",\n    privateApi: "okx",'));
    const r = checkKeylessSources(dir);
    assert.ok(r.findings.includes("market-client.ts: okx-perp has a privateApi profile"), r.findings.join("\n"));
  }));

test("R20 flags the private-API code mentioning a new venue", () =>
  withFixture({}, (r0, dir) => {
    const p = join(dir, `${LIB}/private-api.ts`);
    writeFileSync(p, readFileSync(p, "utf8") + '\nexport const OKX_PROVIDER = "okx";\n');
    const r = checkKeylessSources(dir);
    assert.ok(r.findings.some((f) => f.startsWith(`${LIB}/private-api.ts: mentions OKX`)), r.findings.join("\n"));
  }));

test("R20 flags key handling in the OKX module", () =>
  withFixture({}, (r0, dir) => {
    const p = join(dir, `${LIB}/okx.ts`);
    writeFileSync(p, readFileSync(p, "utf8") + '\nconst h = { "OK-ACCESS-SIGN": sign(secret) };\n');
    const r = checkKeylessSources(dir);
    assert.ok(r.findings.includes(`${LIB}/okx.ts: key/signature/auth handling in a public source`), r.findings.join("\n"));
  }));

// v2.8 (WP26, Task 4): Coinbase joins the public-source modules and must exist without a private profile.
test("R20 flags key handling in the Coinbase module", () =>
  withFixture({}, (r0, dir) => {
    const p = join(dir, `${LIB}/coinbase.ts`);
    writeFileSync(p, readFileSync(p, "utf8") + '\nconst h = { "CB-ACCESS-SIGN": sign(secret) };\n');
    const r = checkKeylessSources(dir);
    assert.ok(r.findings.includes(`${LIB}/coinbase.ts: key/signature/auth handling in a public source`), r.findings.join("\n"));
  }));

test("R20 flags a privateApi profile on the Coinbase source", () =>
  withFixture({}, (r0, dir) => {
    const p = join(dir, `${LIB}/market-client.ts`);
    writeFileSync(p, readFileSync(p, "utf8").replace('label: "Coinbase (US)",', 'label: "Coinbase (US)",\n    privateApi: "coinbase",'));
    const r = checkKeylessSources(dir);
    assert.ok(r.findings.includes("market-client.ts: coinbase has a privateApi profile"), r.findings.join("\n"));
  }));

test("R20 requires the Coinbase source entry", () =>
  withFixture({}, (r0, dir) => {
    const p = join(dir, `${LIB}/market-client.ts`);
    writeFileSync(p, readFileSync(p, "utf8").replace('value: "coinbase",', 'value: "coinbase-gone",'));
    const r = checkKeylessSources(dir);
    assert.ok(r.findings.includes("market-client.ts: coinbase source entry not found"), r.findings.join("\n"));
  }));

// v2.8 (WP26, Task 5): Upbit joins the public-source modules and must exist without a private profile.
test("R20 flags key handling in the Upbit module", () =>
  withFixture({}, (r0, dir) => {
    const p = join(dir, `${LIB}/upbit.ts`);
    writeFileSync(p, readFileSync(p, "utf8") + '\nconst h = { Authorization: `Bearer ${jwt}` };\n');
    const r = checkKeylessSources(dir);
    assert.ok(r.findings.includes(`${LIB}/upbit.ts: key/signature/auth handling in a public source`), r.findings.join("\n"));
  }));

test("R20 flags a privateApi profile on the Upbit source", () =>
  withFixture({}, (r0, dir) => {
    const p = join(dir, `${LIB}/market-client.ts`);
    writeFileSync(p, readFileSync(p, "utf8").replace('label: "Upbit (KR)",', 'label: "Upbit (KR)",\n    privateApi: "upbit",'));
    const r = checkKeylessSources(dir);
    assert.ok(r.findings.includes("market-client.ts: upbit has a privateApi profile"), r.findings.join("\n"));
  }));

test("R20 requires the Upbit source entry", () =>
  withFixture({}, (r0, dir) => {
    const p = join(dir, `${LIB}/market-client.ts`);
    writeFileSync(p, readFileSync(p, "utf8").replace('value: "upbit",', 'value: "upbit-gone",'));
    const r = checkKeylessSources(dir);
    assert.ok(r.findings.includes("market-client.ts: upbit source entry not found"), r.findings.join("\n"));
  }));

test("R20 flags an Upbit path outside the read allowlist in the Upbit module", () =>
  withFixture({}, (r0, dir) => {
    const p = join(dir, `${LIB}/upbit.ts`);
    writeFileSync(p, readFileSync(p, "utf8") + '\nconst x = upbitGet("/v1/orders/chance", quoteGate, "x");\n');
    const r = checkKeylessSources(dir);
    assert.ok(r.findings.some((f) => f.includes("upbit.ts: Upbit path /v1/orders/chance outside the read allowlist")), r.findings.join("\n"));
  }));

// Exchange-scan audit (28 Nov 2026): Gate.io is relayed like Upbit and serves private endpoints on the same host.
const GATE_BAD = {
  "spot orders": 'gateGet("/api/v4/spot/orders?status=open")',
  "spot accounts": "gateGet(`/api/v4/spot/accounts`)",
  "wallet": 'get("/api/v4/wallet/total_balance")',
  "a near miss of a listed path": 'get("/api/v4/spot/tickersx")',
  "full URL literal": 'fetch("https://api.gateio.ws/api/v4/margin/loans")',
  "after the proxy prefix": "fetch(`${GATE_PROXY_PREFIX}/api/v4/spot/my_trades`)",
};
for (const [name, src] of Object.entries(GATE_BAD)) {
  test(`R20 flags a Gate.io path outside GATE_READ_PATHS: ${name}`, () =>
    withFixture({ [`${LIB}/bad-gate.ts`]: `export const x = () => ${src};\n` }, (r) => {
      assert.equal(r.ok, false);
      assert.ok(r.findings.some((f) => f.startsWith(`${LIB}/bad-gate.ts: Gate.io path /api/v4/`) && f.endsWith("outside the read allowlist")), r.findings.join("\n"));
    }));
}

test("R20 allows the Gate.io read paths with their query strings", () =>
  withFixture({
    [`${LIB}/good-gate.ts`]: [
      'get("/api/v4/spot/currency_pairs")', 'get("/api/v4/spot/tickers")',
      "get(`/api/v4/spot/candlesticks?currency_pair=${p}&interval=1h`)", "get(`/api/v4/spot/order_book?currency_pair=${p}&limit=100`)",
    ].map((l) => `export const a${Math.random().toString(36).slice(2)} = () => ${l};`).join("\n"),
  }, (r) => assert.deepEqual(r.findings, [])));

test("R20 flags key handling in the Gate.io module", () =>
  withFixture({}, (r0, dir) => {
    const p = join(dir, `${LIB}/gate.ts`);
    writeFileSync(p, readFileSync(p, "utf8") + '\nconst h = { KEY: k, SIGN: createHmac("sha512", s) };\n');
    const r = checkKeylessSources(dir);
    assert.ok(r.findings.includes(`${LIB}/gate.ts: key/signature/auth handling in a public source`), r.findings.join("\n"));
  }));

test("R20 flags a privateApi profile on the Gate.io source", () =>
  withFixture({}, (r0, dir) => {
    const p = join(dir, `${LIB}/market-client.ts`);
    writeFileSync(p, readFileSync(p, "utf8").replace('label: "Gate.io Spot",', 'label: "Gate.io Spot",\n    privateApi: "gate",'));
    const r = checkKeylessSources(dir);
    assert.ok(r.findings.includes("market-client.ts: gate has a privateApi profile"), r.findings.join("\n"));
  }));

test("R20 flags the private-API code mentioning Gate.io", () =>
  withFixture({ [`${LIB}/private-api.ts`]: 'export const GATE = "https://api.gateio.ws";\n' }, (r) => {
    assert.ok(r.findings.some((f) => f.includes("private-api.ts: mentions Gate.io")), r.findings.join("\n"));
  }));

// v2.8 (WP25): the market-radar modules are public-source modules too.
test("R20 scans lib/radar/*.ts for key, signature and auth handling", () =>
  withFixture({ [`${LIB}/radar/bad.ts`]: 'export const h = { Authorization: "Bearer x" };\n' }, (r) => {
    assert.equal(r.ok, false);
    assert.ok(r.findings.some((f) => f.startsWith(`${LIB}/radar/bad.ts: key/signature/auth handling`)), r.findings.join("\n"));
  }));

test("R20 passes a keyless radar module and ignores comments and tests in lib/radar", () =>
  withFixture({
    [`${LIB}/radar/good.ts`]: '// no signature here\nexport const u = "https://fapi.binance.com/fapi/v1/premiumIndex";\n',
    [`${LIB}/radar/good.test.ts`]: 'export const h = { Authorization: "x" };\n',
  }, (r) => assert.deepEqual(r.findings, [])));
