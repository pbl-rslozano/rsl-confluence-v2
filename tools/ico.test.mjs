// v2.12 (WP54): a PNG-payload ICO writer for the Windows icon's 16/32 px layers from the small master. Run: node --test tools/ico.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeIco, readIco } from "./ico.mjs";

const png = (n) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(n, 7)]);

test("writes a readable ICO", () => {
  const ico = writeIco([{ size: 32, png: png(20) }, { size: 16, png: png(10) }]);
  assert.deepEqual([...ico.subarray(0, 6)], [0, 0, 1, 0, 2, 0]);
  const e = readIco(ico);
  assert.deepEqual(e.map((x) => x.size), [16, 32]); // ascending
  for (const x of e) {
    assert.ok(x.offset + x.length <= ico.length);
    assert.equal(ico.readUInt32BE(x.offset), 0x89504e47);
  }
  assert.equal(readIco(writeIco([{ size: 256, png: png(5) }]))[0].size, 256); // 256 is stored as 0
});
