"use client";
/**
 * help-blocks.tsx — v2.11 (WP48) renders Help Centre blocks (lib/help-md.ts) as React elements only: no HTML string is ever
 * injected. `#id` links call `onLink` (the Help Centre scrolls inside its own panel); images come from the app's own
 * help/ folder, lazy-loaded with their alt text and intrinsic size (v2.11 minors M-8). Every heading and anchor carries data-help-id for those jumps.
 */
import type { ReactNode } from "react";
import { plainText, type HelpBlock, type Inline } from "@/lib/help-md";

export function HelpInlines({ inlines, onLink }: { inlines: Inline[]; onLink: (href: string) => void }): ReactNode {
  return inlines.map((x, i) => {
    switch (x.type) {
      case "text": return x.text;
      case "code": return <code key={i} className="rounded bg-zinc-800 px-1 py-px font-mono text-[0.9em] text-zinc-100">{x.text}</code>;
      case "strong": return <strong key={i} className="font-semibold text-zinc-50"><HelpInlines inlines={x.inlines} onLink={onLink} /></strong>;
      case "em": return <em key={i}><HelpInlines inlines={x.inlines} onLink={onLink} /></em>;
      case "link":
        return (
          <a key={i} href={x.href} className="text-cyan-300 underline underline-offset-2 hover:text-cyan-200"
            onClick={(e) => { e.preventDefault(); onLink(x.href); }}>
            <HelpInlines inlines={x.inlines} onLink={onLink} />
          </a>
        );
    }
  });
}

const H = { 1: "text-xl", 2: "text-lg", 3: "text-base", 4: "text-sm", 5: "text-sm", 6: "text-sm" } as const;

export function HelpBlocks({ blocks, onLink }: { blocks: HelpBlock[]; onLink: (href: string) => void }) {
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.type) {
          case "heading": {
            const Tag = `h${Math.min(6, b.level + 1)}` as "h2"; // the dialog's own title is the h2 level
            return <Tag key={i} data-help-id={b.id} className={`${H[b.level as 1]} mt-5 mb-2 scroll-mt-2 font-semibold text-zinc-50 first:mt-0`}><HelpInlines inlines={b.inlines} onLink={onLink} /></Tag>;
          }
          case "anchor": return <span key={i} data-help-id={b.id} className="block scroll-mt-2" />;
          case "para": return <p key={i} className="my-2 leading-relaxed text-zinc-300"><HelpInlines inlines={b.inlines} onLink={onLink} /></p>;
          case "list": {
            const L = b.ordered ? "ol" : "ul";
            return (
              <L key={i} className={`my-2 ps-5 text-zinc-300 ${b.ordered ? "list-decimal" : "list-disc"}`}>
                {b.items.map((it, k) => <li key={k} className="my-1 [&>p]:my-0"><HelpBlocks blocks={it} onLink={onLink} /></li>)}
              </L>
            );
          }
          case "table":
            return (
              <div key={i} role="region" aria-label={b.head.map(plainText).join(" · ")} tabIndex={0} className="my-3 overflow-x-auto rounded-md border border-zinc-800 [overflow-wrap:normal]">
                <table className="w-full border-collapse text-xs">
                  <thead className="bg-zinc-800/60 text-zinc-100">
                    <tr>{b.head.map((c, k) => <th key={k} scope="col" className="px-2 py-1.5 text-start font-semibold"><HelpInlines inlines={c} onLink={onLink} /></th>)}</tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, k) => (
                      <tr key={k} className="border-t border-zinc-800 align-top">
                        {r.map((c, j) => <td key={j} className="px-2 py-1.5 text-zinc-300"><HelpInlines inlines={c} onLink={onLink} /></td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "code": return <pre key={i} tabIndex={0} className="my-2 overflow-x-auto rounded-md bg-zinc-950 p-2 font-mono text-xs text-zinc-200">{b.text}</pre>;
          case "quote": return <blockquote key={i} className="my-3 border-s-2 border-amber-500/60 bg-amber-500/5 ps-3 py-1"><HelpBlocks blocks={b.blocks} onLink={onLink} /></blockquote>;
          case "rule": return <hr key={i} className="my-4 border-zinc-800" />;
          case "image": {
            const file = b.src.replace(/^images\//, "");
            return (
              <img key={i} src={`help/${file}`} alt={b.alt} width={b.width} height={b.height} loading="lazy" decoding="async"
                className="my-3 h-auto max-w-full rounded-md border border-zinc-800" />
            );
          }
        }
      })}
    </>
  );
}
