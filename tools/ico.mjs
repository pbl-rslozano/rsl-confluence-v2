/**
 * ico.mjs — v2.12 (WP54): write / read a Windows .ico whose images are PNG payloads (Vista+), sizes ascending.
 * Used by tools/gen-native-icons.mjs to put the small master's 16/32 px layers into src-tauri/icons/icon.ico.
 */
/** @param {{ size: number, png: Buffer }[]} entries */
export function writeIco(entries) {
  const list = [...entries].sort((a, b) => a.size - b.size);
  const head = Buffer.alloc(6 + 16 * list.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(list.length, 4);
  let offset = head.length;
  list.forEach((e, i) => {
    const o = 6 + 16 * i, px = e.size >= 256 ? 0 : e.size;
    head.writeUInt8(px, o); head.writeUInt8(px, o + 1); head.writeUInt8(0, o + 2); head.writeUInt8(0, o + 3);
    head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(e.png.length, o + 8); head.writeUInt32LE(offset, o + 12);
    offset += e.png.length;
  });
  return Buffer.concat([head, ...list.map((e) => e.png)]);
}
/** @param {Buffer} buf @returns {{ size: number, offset: number, length: number }[]} */
export function readIco(buf) {
  const n = buf.readUInt16LE(4), out = [];
  for (let i = 0; i < n; i++) { const o = 6 + 16 * i; out.push({ size: buf.readUInt8(o) || 256, length: buf.readUInt32LE(o + 8), offset: buf.readUInt32LE(o + 12) }); }
  return out;
}
