/**
 * report-hash.ts — v2.10 (WP39, audit M-2): the checksum of an exported report.
 *
 * The checksum is SHA-256 of the report's canonical JSON (`stableStringify`: sorted keys, numbers to 8 significant
 * digits) with the hash field itself left out. "Verify a report" recomputes it: it shows whether the file changed since
 * it was made. It is an INTEGRITY CHECK, NOT PROOF: there is no key, so anyone who edits the file can recompute the
 * checksum. Sharing the checksum separately (for example in a message) makes later edits of the file detectable.
 *
 * SHA-256 is implemented here in plain TypeScript (FIPS 180-4), synchronously, because `crypto.subtle` is missing in
 * insecure contexts (the terminal served over http on a LAN) — the same reason engine-config hashes without it.
 * Pure module: no DOM, no storage, no keys or secrets.
 */
import { stableStringify } from "./engine-config";

export const REPORT_HASH_FIELD = "sha256";

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** SHA-256 of a string (UTF-8) or bytes, as lowercase hex. */
export function sha256Hex(input: string | Uint8Array): string {
  const msg = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const bitLen = msg.length * 8;
  const total = Math.ceil((msg.length + 9) / 64) * 64;
  const buf = new Uint8Array(total);
  buf.set(msg);
  buf[msg.length] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(total - 8, Math.floor(bitLen / 0x100000000));
  dv.setUint32(total - 4, bitLen >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }
  return [...h].map((x) => x.toString(16).padStart(8, "0")).join("");
}

const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

/** The report without its hash field, as canonical JSON. */
export function canonicalReport(doc: Record<string, unknown>): string {
  const { [REPORT_HASH_FIELD]: _hash, ...body } = doc;
  return stableStringify(body);
}

/** SHA-256 (hex) of the report's canonical JSON, hash field excluded. */
export function reportChecksum(doc: Record<string, unknown>): string {
  return sha256Hex(canonicalReport(doc));
}

/** The report in canonical form (sorted keys, numbers as the checksum sees them) with its checksum added. */
export function withChecksum<T extends Record<string, unknown>>(doc: T): T & { sha256: string } {
  const { [REPORT_HASH_FIELD]: _hash, ...body } = doc;
  const canonical = JSON.parse(stableStringify(body)) as T;
  return { ...canonical, [REPORT_HASH_FIELD]: sha256Hex(stableStringify(body)) } as T & { sha256: string };
}

/** True when every number survives the canonical rounding, so the checksum covers it exactly. */
function exactNumbers(x: unknown): boolean {
  if (typeof x === "number") return Number.isFinite(x) && Number(x.toPrecision(8)) === x;
  if (Array.isArray(x)) return x.every(exactNumbers);
  if (isObject(x)) return Object.values(x).every(exactNumbers);
  return true;
}

export type VerifyStatus = "ok" | "changed" | "noChecksum" | "invalid";
export interface VerifyResult { status: VerifyStatus; expected?: string; actual?: string }

/**
 * Verify a report's checksum. "ok": the content is what was hashed when the file was made (or someone recomputed the
 * checksum after editing it — this cannot tell). "changed": the content differs from what the checksum covers (a number
 * written with more precision than a report ever carries counts as a change too). "noChecksum": a JSON object without
 * a valid checksum. "invalid": not a JSON object.
 */
export function verifyReport(input: string | unknown): VerifyResult {
  let doc: unknown = input;
  if (typeof input === "string") {
    try { doc = JSON.parse(input); } catch { return { status: "invalid" }; }
  }
  if (!isObject(doc)) return { status: "invalid" };
  const expected = doc[REPORT_HASH_FIELD];
  if (typeof expected !== "string" || !/^[0-9a-f]{64}$/.test(expected)) return { status: "noChecksum" };
  const actual = reportChecksum(doc);
  return { status: actual === expected && exactNumbers(doc) ? "ok" : "changed", expected, actual };
}
