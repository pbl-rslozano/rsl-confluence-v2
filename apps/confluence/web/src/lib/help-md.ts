/**
 * help-md.ts — v2.11 (WP48) the build-time converter from the user guide's Markdown to plain data blocks that the in-app
 * Help Centre renders as React elements. Never produces HTML: raw HTML in the source stays text, HTML comments are
 * dropped, `<a id="x"></a>` becomes an anchor, and only `#id` links survive (`javascript:`, `http(s):`, relative paths and
 * anything else become plain text; v2.11 minors M-1: an allow-list, not a block-list), so the Help Centre works offline and cannot run anything from the documents.
 * Covers what docs/user-guide/en.md and faq.md use: headings, paragraphs, nested lists, tables, quotes, rules, images,
 * fenced code, and inline code / strong / em / links.
 */

export type Inline =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "strong"; inlines: Inline[] }
  | { type: "em"; inlines: Inline[] }
  | { type: "link"; href: string; inlines: Inline[] };

export type HelpBlock =
  | { type: "heading"; level: number; id: string; inlines: Inline[] }
  | { type: "para"; inlines: Inline[] }
  | { type: "list"; ordered: boolean; items: HelpBlock[][] }
  | { type: "table"; head: Inline[][]; rows: Inline[][][] }
  | { type: "code"; text: string }
  | { type: "quote"; blocks: HelpBlock[] }
  | { type: "rule" }
  | { type: "image"; src: string; alt: string; width?: number; height?: number }
  | { type: "anchor"; id: string };

/** GitHub-style heading id: lower case, punctuation dropped, spaces to hyphens. */
export function slug(heading: string): string {
  return heading.toLowerCase().trim().replace(/[^\p{L}\p{N} _-]/gu, "").replace(/ /g, "-");
}

/** Plain text of inlines (for ids, search and alt text). */
export function plainText(inlines: Inline[]): string {
  return inlines.map((i) => (i.type === "text" || i.type === "code" ? i.text : plainText(i.inlines))).join("");
}

// v2.11 minors (M-1): the reader only follows `#id` links, so nothing else is kept as a link.
const safeHref = (href: string) => /^#[\p{L}\p{N}_-]+$/u.test(href);

/* ---------------- inline ---------------- */

function pushText(out: Inline[], text: string) {
  if (!text) return;
  const last = out[out.length - 1];
  if (last?.type === "text") last.text += text;
  else out.push({ type: "text", text });
}

/** Index of the `]` that closes the `[` at `open`, honouring nesting and code spans; -1 if none. */
function closeBracket(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") { i++; continue; }
    if (c === "`") { const j = s.indexOf("`", i + 1); if (j < 0) return -1; i = j; continue; }
    if (c === "[") depth++;
    else if (c === "]" && --depth === 0) return i;
  }
  return -1;
}

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "\\" && i + 1 < s.length && /[\\`*_[\]()|#!<>-]/.test(s[i + 1])) { pushText(out, s[i + 1]); i += 2; continue; }
    if (c === "`") {
      const j = s.indexOf("`", i + 1);
      if (j > i) { out.push({ type: "code", text: s.slice(i + 1, j) }); i = j + 1; continue; }
    }
    if (s.startsWith("**", i)) {
      const j = s.indexOf("**", i + 2);
      if (j > i + 2) { out.push({ type: "strong", inlines: parseInline(s.slice(i + 2, j)) }); i = j + 2; continue; }
    }
    if (c === "*" && s[i + 1] && s[i + 1] !== " " && s[i + 1] !== "*") {
      let j = i + 1;
      while ((j = s.indexOf("*", j)) > 0 && (s[j - 1] === " " || s[j + 1] === "*")) j += s[j + 1] === "*" ? 2 : 1;
      if (j > i + 1) { out.push({ type: "em", inlines: parseInline(s.slice(i + 1, j)) }); i = j + 1; continue; }
    }
    if (c === "[" || (c === "!" && s[i + 1] === "[")) {
      const open = c === "!" ? i + 1 : i;
      const close = closeBracket(s, open);
      if (close > 0 && s[close + 1] === "(") {
        const end = s.indexOf(")", close + 2);
        if (end > 0) {
          const label = s.slice(open + 1, close), href = s.slice(close + 2, end).trim();
          if (c === "!") pushText(out, label); // an image inside a paragraph: keep its alt text
          else if (safeHref(href)) out.push({ type: "link", href, inlines: parseInline(label) });
          else for (const x of parseInline(label)) if (x.type === "text") pushText(out, x.text); else out.push(x);
          i = end + 1;
          continue;
        }
      }
    }
    pushText(out, c);
    i++;
  }
  return out;
}

/* ---------------- blocks ---------------- */

const RE = {
  fence: /^\s*```/,
  heading: /^(#{1,6})\s+(.*?)\s*#*\s*$/,
  rule: /^\s*(-{3,}|\*{3,})\s*$/,
  image: /^\s*(!\[[^\]]*\]\([^)\s]+\)\s*)+$/,
  anchor: /^\s*<a id="([^"]+)"><\/a>\s*(.*)$/,
  quote: /^\s*>\s?/,
  item: /^(\s*)([-*]|\d+\.)\s+(.*)$/,
  tableSep: /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/,
};
const indentOf = (l: string) => l.length - l.trimStart().length;
const isBlank = (l: string) => l.trim() === "";

/** Table cells: split on `|` outside code spans and escapes; `\|` becomes `|`. */
function cells(line: string): Inline[][] {
  let t = line.trim();
  if (t.startsWith("|")) t = t.slice(1);
  if (t.endsWith("|") && !t.endsWith("\\|")) t = t.slice(0, -1);
  const out: string[] = [];
  let cur = "", code = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === "\\" && t[i + 1] === "|") { cur += code ? "\\|" : "\\|"; i++; continue; }
    if (c === "`") code = !code;
    if (c === "|" && !code) { out.push(cur); cur = ""; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map((x) => parseInline(x.trim().replace(/`([^`]*)`/g, (m) => m.replace(/\\\|/g, "|"))));
}

function startsBlock(lines: string[], i: number): boolean {
  const l = lines[i];
  return RE.fence.test(l) || RE.heading.test(l) || RE.rule.test(l) || RE.image.test(l) || RE.anchor.test(l)
    || RE.quote.test(l) || RE.item.test(l) || (l.trim().startsWith("|") && RE.tableSep.test(lines[i + 1] ?? ""));
}

function parseLines(lines: string[], used: Map<string, number>): HelpBlock[] {
  const out: HelpBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) { i++; continue; }

    if (RE.fence.test(line)) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !RE.fence.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push({ type: "code", text: body.join("\n") });
      continue;
    }
    const a = RE.anchor.exec(line);
    if (a) {
      out.push({ type: "anchor", id: a[1] });
      if (a[2].trim()) lines[i] = a[2]; else i++;
      continue;
    }
    const h = RE.heading.exec(line);
    if (h) {
      const inlines = parseInline(h[2]);
      const base = slug(plainText(inlines)) || "section";
      const n = used.get(base) ?? 0;
      used.set(base, n + 1);
      out.push({ type: "heading", level: h[1].length, id: n ? `${base}-${n}` : base, inlines });
      i++;
      continue;
    }
    if (RE.rule.test(line)) { out.push({ type: "rule" }); i++; continue; }
    if (RE.image.test(line)) {
      for (const m of line.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)) out.push({ type: "image", src: m[2], alt: m[1] });
      i++;
      continue;
    }

    if (line.trim().startsWith("|") && RE.tableSep.test(lines[i + 1] ?? "")) {
      const head = cells(line);
      const rows: Inline[][][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(cells(lines[i++]));
      out.push({ type: "table", head, rows });
      continue;
    }
    if (RE.quote.test(line)) {
      const body: string[] = [];
      while (i < lines.length && RE.quote.test(lines[i])) body.push(lines[i++].replace(RE.quote, ""));
      out.push({ type: "quote", blocks: parseLines(body, used) });
      continue;
    }
    const m = RE.item.exec(line);
    if (m) {
      const indent = m[1].length, ordered = /\d/.test(m[2]);
      const items: HelpBlock[][] = [];
      while (i < lines.length) {
        const mm = RE.item.exec(lines[i]);
        if (!mm || mm[1].length !== indent || /\d/.test(mm[2]) !== ordered) break;
        const offset = indent + mm[2].length + 1;
        const body = [mm[3]];
        i++;
        // The item's own lines: more-indented lines, and blank lines followed by more-indented lines.
        while (i < lines.length) {
          if (isBlank(lines[i])) {
            let k = i;
            while (k < lines.length && isBlank(lines[k])) k++;
            if (k < lines.length && indentOf(lines[k]) > indent) { body.push(""); i = k; continue; }
            break;
          }
          if (indentOf(lines[i]) <= indent) break;
          const cut = Math.min(indentOf(lines[i]), offset);
          body.push(lines[i].slice(cut));
          i++;
        }
        items.push(parseLines(body, used));
        // A blank line between items keeps the list going.
        let k = i;
        while (k < lines.length && isBlank(lines[k])) k++;
        const next = RE.item.exec(lines[k] ?? "");
        if (k > i && next && next[1].length === indent && /\d/.test(next[2]) === ordered) i = k;
      }
      out.push({ type: "list", ordered, items });
      continue;
    }
    // Paragraph: until a blank line or the start of another block.
    const text: string[] = [line.trim()];
    i++;
    while (i < lines.length && !isBlank(lines[i]) && !startsBlock(lines, i)) text.push(lines[i++].trim());
    out.push({ type: "para", inlines: parseInline(text.join(" ")) });
  }
  return out;
}

/** Converts Markdown to Help Centre blocks. HTML comments are removed outside fenced code. */
export function toBlocks(md: string): HelpBlock[] {
  const parts = md.replace(/\r\n?/g, "\n").split(/(^\s*```[^\n]*\n[\s\S]*?^\s*```\s*$)/m);
  const cleaned = parts.map((p, k) => (k % 2 ? p : p.replace(/<!--[\s\S]*?-->/g, ""))).join("");
  return parseLines(cleaned.split("\n"), new Map());
}

function walk(blocks: HelpBlock[], onBlock: (b: HelpBlock) => void, onInline: (i: Inline) => void) {
  const inl = (xs: Inline[]) => xs.forEach((x) => { onInline(x); if (x.type === "strong" || x.type === "em" || x.type === "link") inl(x.inlines); });
  for (const b of blocks) {
    onBlock(b);
    if (b.type === "heading" || b.type === "para") inl(b.inlines);
    else if (b.type === "list") b.items.forEach((it) => walk(it, onBlock, onInline));
    else if (b.type === "quote") walk(b.blocks, onBlock, onInline);
    else if (b.type === "table") [b.head, ...b.rows].forEach((r) => r.forEach(inl));
  }
}

/** Every heading id and anchor id in the blocks. */
export function collectIds(blocks: HelpBlock[]): Set<string> {
  const ids = new Set<string>();
  walk(blocks, (b) => { if (b.type === "heading" || b.type === "anchor") ids.add(b.id); }, () => {});
  return ids;
}

/** Every link target in the blocks. */
export function collectLinks(blocks: HelpBlock[]): string[] {
  const out: string[] = [];
  walk(blocks, () => {}, (i) => { if (i.type === "link") out.push(i.href); });
  return out;
}

/** v2.11 minors (M-3): FAQ items — "## Topic" groups, "### Question" items; the answer is everything up to the next heading. */
export function faqItems(md: string): { id: string; topic: string; q: string; a: HelpBlock[] }[] {
  const items: { id: string; topic: string; q: string; a: HelpBlock[] }[] = [];
  let topic = "";
  for (const b of toBlocks(md)) {
    if (b.type === "heading" && b.level <= 2) { topic = plainText(b.inlines); continue; }
    if (b.type === "heading" && b.level === 3) { items.push({ id: b.id, topic, q: plainText(b.inlines), a: [] }); continue; }
    if (items.length) items[items.length - 1].a.push(b);
  }
  return items;
}

/** v2.11 minors (M-8): pixel size from a WebP file's header (VP8, VP8L or VP8X); null when it is not a WebP. */
export function webpSize(buf: Uint8Array): { width: number; height: number } | null {
  if (buf.length < 30) return null;
  const tag = (o: number) => String.fromCharCode(buf[o], buf[o + 1], buf[o + 2], buf[o + 3]);
  if (tag(0) !== "RIFF" || tag(8) !== "WEBP") return null;
  const kind = tag(12);
  if (kind === "VP8X") return { width: 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16)), height: 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16)) };
  if (kind === "VP8L" && buf[20] === 0x2f) {
    const bits = (buf[21] | (buf[22] << 8) | (buf[23] << 16) | (buf[24] << 24)) >>> 0;
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) };
  }
  if (kind === "VP8 " && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
    return { width: (buf[26] | (buf[27] << 8)) & 0x3fff, height: (buf[28] | (buf[29] << 8)) & 0x3fff };
  }
  return null;
}

/** v2.11 minors (M-8): copies the blocks with `width`/`height` on every image (nested ones too) that `sizeOf` can size. */
export function withImageSizes(blocks: HelpBlock[], sizeOf: (src: string) => { width: number; height: number } | null): HelpBlock[] {
  return blocks.map((b): HelpBlock => {
    if (b.type === "image") { const z = sizeOf(b.src); return z ? { ...b, width: z.width, height: z.height } : b; }
    if (b.type === "list") return { ...b, items: b.items.map((it) => withImageSizes(it, sizeOf)) };
    if (b.type === "quote") return { ...b, blocks: withImageSizes(b.blocks, sizeOf) };
    return b;
  });
}
