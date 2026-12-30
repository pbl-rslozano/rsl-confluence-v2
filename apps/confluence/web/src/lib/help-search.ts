/**
 * help-search.ts — v2.11 (WP48) the Help Centre's contents list and search, over the generated manual and FAQ
 * (help-content.generated.json). Plain substring search, case-insensitive, at least 2 characters, at most 50 results,
 * FAQ answers first. Runs on the device; nothing is sent anywhere.
 */
import { plainText, type HelpBlock, type Inline } from "./help-md";

export interface HelpContent {
  manual: { version: string; sha256: string; blocks: HelpBlock[] };
  faq: { sha256: string; items: { id: string; topic: string; q: string; a: HelpBlock[] }[] };
}
export interface HelpEntry { kind: "manual" | "faq"; id: string; title: string; text: string }
export interface HelpIndex { entries: HelpEntry[] }
export interface HelpHit { kind: "manual" | "faq"; id: string; title: string; snippet: string }

const cellText = (cells: Inline[][]) => cells.map(plainText).join(" · ");

/** Plain text of blocks, one line per block. */
export function blocksText(blocks: HelpBlock[]): string {
  return blocks.map((b): string => {
    switch (b.type) {
      case "heading": case "para": return plainText(b.inlines);
      case "list": return b.items.map(blocksText).join("\n");
      case "table": return [cellText(b.head), ...b.rows.map(cellText)].join("\n");
      case "code": return b.text;
      case "quote": return blocksText(b.blocks);
      case "image": return b.alt;
      default: return "";
    }
  }).filter(Boolean).join("\n");
}

/** The manual's top-level sections (## headings), for the contents list. */
export function sections(blocks: HelpBlock[]): { id: string; title: string }[] {
  return blocks.flatMap((b) => (b.type === "heading" && b.level === 2 ? [{ id: b.id, title: plainText(b.inlines) }] : []));
}

export function buildIndex(content: HelpContent): HelpIndex {
  const entries: HelpEntry[] = content.faq.items.map((i) => ({ kind: "faq", id: i.id, title: i.q, text: blocksText(i.a) }));
  let cur: HelpEntry | null = null;
  const body: HelpBlock[] = [];
  const flush = () => { if (cur) { cur.text = blocksText(body); entries.push(cur); } body.length = 0; };
  for (const b of content.manual.blocks) {
    if (b.type === "heading" && b.level <= 3) { flush(); cur = { kind: "manual", id: b.id, title: plainText(b.inlines), text: "" }; }
    else body.push(b);
  }
  flush();
  return { entries };
}

const MAX = 50;

export function search(index: HelpIndex, q: string): HelpHit[] {
  const needle = q.trim().toLowerCase();
  if (needle.length < 2) return [];
  const hits: HelpHit[] = [];
  for (const kind of ["faq", "manual"] as const) {
    for (const e of index.entries) {
      if (e.kind !== kind) continue;
      const inText = e.text.toLowerCase().indexOf(needle);
      const inTitle = e.title.toLowerCase().indexOf(needle);
      if (inText < 0 && inTitle < 0) continue;
      const src = inText >= 0 ? e.text : e.title, at = inText >= 0 ? inText : inTitle;
      const from = Math.max(0, at - 50), to = Math.min(src.length, at + needle.length + 70);
      const snippet = (from > 0 ? "…" : "") + src.slice(from, to).replace(/\s+/g, " ").trim() + (to < src.length ? "…" : "");
      hits.push({ kind, id: e.id, title: e.title, snippet });
      if (hits.length >= MAX) return hits;
    }
  }
  return hits;
}

/** Splits `text` into plain and matched parts (case-insensitive, literal, queries under 2 characters match nothing). */
export function markParts(text: string, q: string): { text: string; mark: boolean }[] {
  const needle = q.trim().toLowerCase();
  if (needle.length < 2) return [{ text, mark: false }];
  const out: { text: string; mark: boolean }[] = [];
  const hay = text.toLowerCase();
  let at = 0;
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, at)) {
    if (i > at) out.push({ text: text.slice(at, i), mark: false });
    out.push({ text: text.slice(i, i + needle.length), mark: true });
    at = i + needle.length;
  }
  if (at < text.length) out.push({ text: text.slice(at), mark: false });
  return out;
}
