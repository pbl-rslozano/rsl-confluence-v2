// v2.1 — origin policy for the localhost gateway (Tauri origins allowed; null/foreign refused).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const PORT = 18787 + Math.floor(Math.random() * 500);
const TOKEN = "test-token-0123456789abcdef";

async function withServer(fn, recorderDir = "", nodeArgs = []) {
  const child = spawn(process.execPath, [...nodeArgs, fileURLToPath(new URL("./server.mjs", import.meta.url))], {
    env: { ...process.env, CONFLUENCE_GATEWAY_PORT: String(PORT), CONFLUENCE_GATEWAY_TOKEN: TOKEN, CONFLUENCE_RECORDER_DIR: recorderDir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    for (let i = 0; i < 50; i++) {
      try { await fetch(`http://127.0.0.1:${PORT}/profiles`); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
    await fn();
  } finally {
    child.kill();
  }
}

const get = (origin) => fetch(`http://127.0.0.1:${PORT}/profiles`, {
  headers: { ...(origin ? { Origin: origin } : {}), Authorization: `Bearer ${TOKEN}` },
});

test("gateway origin policy", async () => {
  await withServer(async () => {
    for (const ok of ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost", "http://127.0.0.1:8770"]) {
      const r = await get(ok);
      assert.equal(r.status, 200, `${ok} should be allowed`);
      assert.equal(r.headers.get("access-control-allow-origin"), ok);
    }
    for (const bad of ["null", "https://evil.example", "http://tauri.localhost.evil.example", "capacitor://localhost"]) {
      const r = await get(bad);
      assert.equal(r.status, 403, `${bad} should be refused`);
    }
    assert.equal((await get(null)).status, 403, "missing Origin is refused");
  });
});

test("recorder sync is opt-in, authenticated and uses fixed filenames", async () => {
  const dir = mkdtempSync(join(tmpdir(), "confluence-gateway-"));
  const headers = { Origin: "http://127.0.0.1:8770", Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" };
  const url = "http://127.0.0.1:" + PORT + "/recorder/";
  const rule = { id: "fixture", source: "binance", timeframe: "4h", symbols: ["BTCUSDT"], threshold: 70 };
  try {
    await withServer(async () => {
      assert.equal((await fetch(url + "inbox", { headers })).status, 404);
    });
    await withServer(async () => {
      assert.equal((await fetch(url + "inbox", { headers: { Origin: headers.Origin } })).status, 401);
      const bad = await fetch(url + "rules", { method: "POST", headers, body: JSON.stringify({ version: 1, rules: [{ ...rule, symbols: ["../x"] }] }) });
      assert.equal(bad.status, 400);
      const deployed = await fetch(url + "rules", { method: "POST", headers, body: JSON.stringify({ version: 1, rules: [rule] }) });
      assert.equal(deployed.status, 200);
      assert.deepEqual(JSON.parse(readFileSync(join(dir, "workspace-rules.json"), "utf8")).rules, [rule]);
      const second = { ...rule, id: "second", threshold: 55 };
      const updated = await fetch(url + "rules", { method: "POST", headers, body: JSON.stringify({ version: 1, rules: [second] }) });
      assert.equal(updated.status, 200);
      assert.deepEqual(JSON.parse(readFileSync(join(dir, "workspace-rules.json"), "utf8")).rules, [rule, second]);
      const inbox = { version: 1, events: [{ id: "fixture" }] };
      writeFileSync(join(dir, "workspace-inbox.json"), JSON.stringify(inbox));
      assert.deepEqual(await (await fetch(url + "inbox", { headers })).json(), inbox);
    }, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v2.10 (WP42, audit L-2): POST /recorder/rules accepts workspace-rules v2; a v2 file round-trips and a v1 merge never downgrades it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "confluence-gateway-v2-"));
  const headers = { Origin: "http://127.0.0.1:8770", Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" };
  const url = "http://127.0.0.1:" + PORT + "/recorder/rules";
  const read = () => JSON.parse(readFileSync(join(dir, "workspace-rules.json"), "utf8"));
  // As the app's alertDeployment writes it (rule logic is opaque here: the recorder rebuilds and checks every id).
  const ladder = { v: 1, tfs: ["15m", "1h", "4h", "1d"], root: { op: "all", items: [{ kind: "signal", tf: 2, params: { min: 1 } }] } };
  const v2 = { version: 2, revision: "2026-12-13T00:00:00.000Z", rules: [
    { id: "a1b2c3d4e5f60718", kind: "rules", name: "Ladder A", source: "binance", timeframe: "15m", symbols: [], channel: "telegram", rules: ladder },
    { id: "0f1e2d3c4b5a6978", kind: "strategy", name: "Trend", source: "okx", timeframe: "4h", symbols: ["BTCUSDT"], channel: "inbox",
      strategy: { v: 1, name: "Trend", side: "long", entry: { v: 1, tfs: ["4h"], root: { op: "all", items: [] } } } },
    { id: "1122334455667788", kind: "regime", name: "BTC regime", source: "binance", timeframe: "1d", symbols: ["BTCUSDT"], channel: "webhook" },
  ] };
  const v1 = { id: "legacy", source: "binance", timeframe: "4h", symbols: ["BTCUSDT"], threshold: 70 };
  try {
    await withServer(async () => {
      const post = (body) => fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
      assert.equal((await post(v2)).status, 200);
      const stored = read();
      assert.equal(stored.version, 2);
      assert.deepEqual(stored.rules, v2.rules, "a v2 file round-trips unchanged");
      // A v1 file merged into it: still version 2, every v2 rule kept, the v1 rule added.
      assert.equal((await post({ version: 1, rules: [v1] })).status, 200);
      const merged = read();
      assert.equal(merged.version, 2, "a v1 merge does not downgrade the file");
      assert.deepEqual(merged.rules, [...v2.rules, v1]);
      // Bad v2 entries are refused (unknown kind or channel, a regime with two pairs, a v2 kind inside a v1 file, bad pairs).
      for (const bad of [
        { ...v2, rules: [{ ...v2.rules[0], kind: "order" }] },
        { ...v2, rules: [{ ...v2.rules[0], channel: "sms" }] },
        { ...v2, rules: [{ ...v2.rules[2], symbols: ["BTCUSDT", "ETHUSDT"] }] },
        { ...v2, rules: [{ ...v2.rules[0], rules: undefined }] },
        { ...v2, rules: [{ ...v2.rules[0], symbols: ["../x"] }] },
        { version: 1, rules: [v2.rules[0]] },
        { version: 3, rules: [] },
      ]) assert.equal((await post(bad)).status, 400, JSON.stringify(bad).slice(0, 120));
      assert.deepEqual(read(), merged, "a refused file changes nothing");
      // Review m-7: a v2 upload replaces the stored v2 rules (the app exports every switched-on rule) and keeps the v1
      // rules, so a file with 49 v2 rules and the v1 rule takes a new v2 upload instead of locking itself at 50 ids.
      const many = { version: 2, rules: Array.from({ length: 49 }, (_, i) => ({ ...v2.rules[2], id: `r${String(i).padStart(15, "0")}`, name: `Regime ${i}` })) };
      assert.equal((await post(many)).status, 200);
      assert.deepEqual(read().rules.map((r) => r.id), [v1.id, ...many.rules.map((r) => r.id)], "v2 rules replaced, v1 kept");
      // Fix round 2 (N-4): a v1 upload with a new id into a full file (49 v2 + 1 v1) is refused with a specific message
      // that counts both kinds, and changes nothing.
      const full = read();
      const v1new = await post({ version: 1, rules: [{ ...v1, id: "legacy-2" }] });
      assert.equal(v1new.status, 400);
      assert.match((await v1new.json()).error, /would hold 51 rules \(49 alert rules, 2 score rules\); the limit is 50/);
      assert.deepEqual(read(), full, "refused: the file is unchanged");
      const next = { version: 2, rules: [{ ...v2.rules[0], id: "ffffffffffffffff", name: "New ladder" }, { ...many.rules[0], name: "Regime 0 renamed" }] };
      const replacedRes = await post(next);
      assert.equal(replacedRes.status, 200, "49 stored v2 + 1 v1 + a new id is not refused");
      // The response says what the v2 upload replaced: updated ids, ids no longer in the file, score rules kept.
      const body = await replacedRes.json();
      assert.equal(typeof body.revision, "string");
      assert.deepEqual(body.replaced, [many.rules[0].id]);
      assert.equal(body.dropped.length, 48);
      assert.ok(body.dropped.includes(many.rules[1].id) && !body.dropped.includes(many.rules[0].id));
      assert.equal(body.kept, 1);
      assert.deepEqual(read().rules.map((r) => r.id), [v1.id, "ffffffffffffffff", many.rules[0].id]);
      assert.equal(read().version, 2);
    }, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("provider data routes answer 409 while no provider is connected", async () => {
  const headers = { Origin: "http://127.0.0.1:8770", Authorization: "Bearer " + TOKEN };
  const base = "http://127.0.0.1:" + PORT + "/providers/";
  await withServer(async () => {
    const etf = await fetch(base + "etf-flows", { headers });
    assert.equal(etf.status, 409);
    assert.deepEqual(await etf.json(), { error: "No ETF-flow provider key is connected." });
    const whale = await fetch(base + "whale-alerts?min=5000000", { headers });
    assert.equal(whale.status, 409);
    assert.equal((await fetch(base + "etf-flows", { headers: { Origin: headers.Origin } })).status, 401);
  });
});

const authHeaders = { Origin: "http://127.0.0.1:8770", Authorization: "Bearer " + TOKEN };
const MB20 = 20 * 1024 * 1024;
const NAME = "confluence-backup-20261117T080000Z.json";

test("backup upload has its own 20 MB limit; every other route keeps 32 KB; /backup/* needs the token", async () => {
  const base = "http://127.0.0.1:" + PORT;
  await withServer(async () => {
    const big = await fetch(`${base}/backup/upload?profile=none&name=${NAME}`, { method: "POST", headers: authHeaders, body: Buffer.alloc(MB20 + 1, 0x61) });
    assert.equal(big.status, 413);
    assert.deepEqual(await big.json(), { error: "Backup is larger than 20 MB." });
    const exact = await fetch(`${base}/backup/upload?name=${NAME}`, { method: "POST", headers: authHeaders, body: Buffer.alloc(MB20, 0x61) });
    assert.equal(exact.status, 409, "exactly 20 MB is accepted for reading; no profile -> 409");
    assert.deepEqual(await exact.json(), { error: "No backup bucket key is connected." });
    const json = { ...authHeaders, "Content-Type": "application/json" };
    const tooBig = await fetch(`${base}/providers/connect`, { method: "POST", headers: json, body: JSON.stringify({ provider: "coinglass", apiKey: "x".repeat(33 * 1024) }) });
    assert.equal(tooBig.status, 400);
    assert.deepEqual(await tooBig.json(), { error: "Request is too large." });
    assert.equal((await fetch(`${base}/backup/list?profile=none`, { headers: { Origin: authHeaders.Origin } })).status, 401);
    assert.equal((await fetch(`${base}/backup/list?profile=none`, { headers: { Authorization: authHeaders.Authorization } })).status, 403, "origin check applies");
    for (const [method, path] of [["GET", "/backup/list?profile=00000000-0000-0000-0000-000000000000"], ["GET", `/backup/download?profile=x&name=${NAME}`]]) {
      assert.equal((await fetch(base + path, { method, headers: authHeaders })).status, 409, path);
    }
    assert.equal((await fetch(`${base}/backup/nope`, { headers: authHeaders })).status, 404);
    assert.equal((await fetch(`${base}/backup/list`, { method: "POST", headers: authHeaders, body: "{}" })).status, 404);
    const options = await fetch(`${base}/backup/upload`, { method: "OPTIONS", headers: authHeaders });
    assert.equal(options.headers.get("access-control-allow-methods"), "GET,POST,DELETE,OPTIONS", "CORS methods are unchanged");
  });
});

test("backup routes end to end against a fake S3 (no network): connect, upload, list, download, errors, disconnect", async () => {
  const SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
  const dir = mkdtempSync(join(tmpdir(), "confluence-gateway-s3-"));
  const preload = join(dir, "fake-s3.mjs");
  // Replaces fetch inside the spawned gateway only. Same hosts and paths as the real S3 API; keeps objects in memory.
  writeFileSync(preload, `
    const objects = new Map();
    globalThis.fetch = async (url, init = {}) => {
      const u = new URL(url);
      if (u.protocol !== "https:" || u.host !== "s3.us-west-004.backblazeb2.com" || init.redirect !== "manual") return new Response("no", { status: 599 });
      if (!/^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\\//.test(init.headers.authorization) || JSON.stringify(init).includes(${JSON.stringify(SECRET)})) return new Response("unsigned", { status: 598 });
      const bucket = u.pathname.split("/")[1];
      if (init.method === "HEAD") return new Response(null, { status: 200 });
      if (init.method === "GET" && u.pathname === "/") {
        return process.env.FAKE_OTHER_BUCKETS === "1"
          ? new Response("<ListAllMyBucketsResult><Bucket><Name>rsl-backup-test</Name></Bucket><Bucket><Name>other</Name></Bucket></ListAllMyBucketsResult>", { status: 200 })
          : new Response("denied", { status: 403 });
      }
      const key = u.pathname.slice(1 + bucket.length + 1);
      if (init.method === "PUT") {
        if (key.includes("20261231")) return new Response("boom ${SECRET}", { status: 500 });
        objects.set(key, Buffer.from(init.body));
        return new Response(null, { status: 200 });
      }
      if (init.method === "GET" && u.pathname === "/" + bucket) {
        return new Response("<ListBucketResult>" + [...objects].map(([k, v]) => "<Contents><Key>" + k + "</Key><LastModified>2026-11-17T08:00:00.000Z</LastModified><Size>" + v.length + "</Size></Contents>").join("") + "</ListBucketResult>", { status: 200 });
      }
      if (init.method === "GET") return objects.has(key) ? new Response(objects.get(key), { status: 200 }) : new Response("missing", { status: 404 });
      return new Response("no", { status: 400 });
    };
  `);
  const base = "http://127.0.0.1:" + PORT;
  const json = { ...authHeaders, "Content-Type": "application/json" };
  const payload = { provider: "b2", accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: SECRET, bucket: "rsl-backup-test", region: "us-west-004" };
  try {
    await withServer(async () => {
      const connected = await fetch(`${base}/providers/connect`, { method: "POST", headers: json, body: JSON.stringify(payload) });
      assert.equal(connected.status, 200);
      const { profile } = await connected.json();
      assert.equal(profile.bucket, "rsl-backup-test");
      assert.ok(!JSON.stringify(profile).includes(SECRET));
      const listing = await (await fetch(`${base}/providers`, { headers: authHeaders })).text();
      assert.ok(!listing.includes(SECRET) && !listing.includes("AKIAIOSFODNN7EXAMPLE"));
      const q = (name) => `profile=${profile.id}&name=${name}`;
      const text = JSON.stringify({ v: 1, data: "ünï" });
      const up = await fetch(`${base}/backup/upload?${q(NAME)}`, { method: "POST", headers: authHeaders, body: text });
      assert.equal(up.status, 200);
      const uploaded = await up.json();
      assert.deepEqual({ name: uploaded.name, size: uploaded.size }, { name: NAME, size: Buffer.byteLength(text) });
      assert.ok(!Number.isNaN(Date.parse(uploaded.modifiedAt)));
      const list = await (await fetch(`${base}/backup/list?profile=${profile.id}`, { headers: authHeaders })).json();
      assert.deepEqual(list.files.map((f) => f.name), [NAME]);
      const down = await fetch(`${base}/backup/download?${q(NAME)}`, { headers: authHeaders });
      assert.equal(down.status, 200);
      assert.equal(down.headers.get("content-type"), "application/json; charset=utf-8");
      assert.equal(await down.text(), text);
      for (const bad of ["../x.json", "x.json", "rsl-confluence%2F" + NAME, ""]) {
        assert.equal((await fetch(`${base}/backup/upload?${q(bad)}`, { method: "POST", headers: authHeaders, body: "{}" })).status, 400, bad);
        assert.equal((await fetch(`${base}/backup/download?${q(bad)}`, { headers: authHeaders })).status, 400, bad);
      }
      // Early refusals do not wait for the body; a chunked body (no Content-Length) is counted as it streams.
      assert.equal((await fetch(`${base}/backup/upload?${q("bad.json")}`, { method: "POST", headers: authHeaders, body: Buffer.alloc(2 * 1024 * 1024, 0x61) })).status, 400);
      assert.equal((await fetch(`${base}/backup/upload?profile=00000000-0000-0000-0000-000000000000&name=${NAME}`, { method: "POST", headers: authHeaders, body: Buffer.alloc(2 * 1024 * 1024, 0x61) })).status, 409);
      let sent = 0;
      const chunked = new ReadableStream({ pull(c) { if (sent > MB20) c.close(); else { sent += 1024 * 1024; c.enqueue(new Uint8Array(1024 * 1024)); } } });
      const streamed = await fetch(`${base}/backup/upload?${q(NAME)}`, { method: "POST", headers: authHeaders, body: chunked, duplex: "half" });
      assert.equal(streamed.status, 413);
      assert.deepEqual(await streamed.json(), { error: "Backup is larger than 20 MB." });
      const failed = await fetch(`${base}/backup/upload?${q("confluence-backup-20261231T000000Z.json")}`, { method: "POST", headers: authHeaders, body: "{}" });
      assert.equal(failed.status, 502);
      const failedText = await failed.text();
      assert.equal(failedText, JSON.stringify({ error: "The bucket did not accept the request." }));
      assert.equal((await fetch(`${base}/backup/download?${q("confluence-backup-20200101T000000Z.json")}`, { headers: authHeaders })).status, 502);
      assert.equal((await fetch(`${base}/providers/${profile.id}`, { method: "DELETE", headers: authHeaders })).status, 200);
      assert.equal((await fetch(`${base}/backup/list?profile=${profile.id}`, { headers: authHeaders })).status, 409, "disconnected key is gone");
    }, "", ["--import", pathToFileURL(preload).href]);
    // A key that can list another bucket is refused at connect, with the fixed message and no secret.
    process.env.FAKE_OTHER_BUCKETS = "1";
    await withServer(async () => {
      const refused = await fetch(`${base}/providers/connect`, { method: "POST", headers: json, body: JSON.stringify(payload) });
      assert.equal(refused.status, 400);
      const text = await refused.text();
      assert.equal(text, JSON.stringify({ error: "This key can reach other buckets. Create a key restricted to one bucket." }));
    }, "", ["--import", pathToFileURL(preload).href]);
  } finally {
    delete process.env.FAKE_OTHER_BUCKETS;
    rmSync(dir, { recursive: true, force: true });
  }
});

// Final review M-8: an upload refused before its body is read (token, Host, Origin, and the /backup/upload refusals) gets
// its answer, not a reset.
test("M-8 a 20 MB upload refused for its token, Origin, Host or profile receives its answer, not a connection reset", async () => {
  // The client runs in its own process (inside this test process the race does not show): 20 MB POSTs written in one go
  // with `Connection: close`, where Node closes the socket as soon as the answer is sent and a body still arriving is reset.
  const dir = mkdtempSync(join(tmpdir(), "confluence-gateway-m8-"));
  const client = join(dir, "client.mjs");
  writeFileSync(client, `
    import { request } from "node:http";
    const [port, token, name] = process.argv.slice(2);
    const body = Buffer.alloc(20 * 1024 * 1024, 0x61);
    const post = (headers) => new Promise((resolve) => {
      const req = request({ host: "127.0.0.1", port: Number(port), method: "POST", path: "/backup/upload?profile=none&name=" + name, headers: { "content-length": body.length, ...headers } }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
      req.on("error", (e) => resolve("reset:" + e.code));
      req.end(body);
    });
    const origin = "http://127.0.0.1:8770";
    const cases = {
      token: { origin, authorization: "Bearer wrong-token" },
      origin: { origin: "https://evil.example", authorization: "Bearer " + token },
      host: { host: "evil.example:8787", origin, authorization: "Bearer " + token },
      profile: { origin, authorization: "Bearer " + token },
    };
    const out = {};
    for (const close of [true, false]) for (let round = 0; round < 6; round++) for (const [k, h] of Object.entries(cases)) {
      const key = k + (close ? " close " : " keep-alive ") + (await post(close ? { ...h, connection: "close" } : h));
      out[key] = (out[key] ?? 0) + 1;
    }
    console.log(JSON.stringify(out));
  `);
  try {
    await withServer(async () => {
      const r = spawnSync(process.execPath, [client, String(PORT), TOKEN, NAME], { encoding: "utf8", timeout: 120_000 });
      const seen = JSON.parse(r.stdout.trim().split("\n").pop());
      const want = {};
      for (const [k, status] of [["token", 401], ["origin", 403], ["host", 403], ["profile", 409]]) for (const c of ["close", "keep-alive"]) want[`${k} ${c} ${status}`] = 6;
      assert.deepEqual(seen, want);
      const viaFetch = await fetch(`http://127.0.0.1:${PORT}/backup/upload?profile=none&name=${NAME}`, { method: "POST", headers: { ...authHeaders, Authorization: "Bearer wrong-token" }, body: Buffer.alloc(MB20, 0x61) }).then((x) => x.status, () => "reset");
      assert.equal(viaFetch, 401);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
