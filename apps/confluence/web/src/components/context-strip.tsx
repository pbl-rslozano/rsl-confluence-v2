"use client";
/**
 * context-strip.tsx — v2.11 (WP49) the strip the Fear & Greed chip opens: the Fear & Greed panel and the Market dominance
 * card. From 1024 px they sit side by side, half the row each (owner, 29 Dec 2026: "Show values" labels are thinned there).
 * Below 1024 px they are one horizontal swipe (final review, owner 29 Dec 2026): a native scroller with mandatory x snap,
 * one full-width card per snap point, and two 24 px dot buttons under it that bring a card into view (aria-current on the
 * one shown); on a phone the cards and the dots together keep the strip's 15 vh height limit (55 vh from 640 px). Context only: nothing here reaches scoring.
 */
import { useRef, useState } from "react";
import { useRsl } from "@/rsl/RslContext";
import type { FngPort } from "@/lib/fear-greed";
import { FearGreedPanel } from "@/components/fear-greed";
import { DominancePanel } from "@/components/market-dominance";

export function ContextStrip({ port }: { port: FngPort }) {
  const { t } = useRsl();
  const strip = useRef<HTMLDivElement>(null);
  const fngCard = useRef<HTMLDivElement>(null);
  const domCard = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(0);
  // Which card is in view: scrollLeft is 0 → -width in right-to-left layouts, so its size is what counts.
  const onScroll = () => {
    const s = strip.current;
    if (s && s.clientWidth > 0) setShown(Math.abs(s.scrollLeft) >= s.clientWidth / 2 ? 1 : 0);
  };
  const go = (i: number) => {
    (i ? domCard : fngCard).current?.scrollIntoView({ block: "nearest", inline: "start" });
    setShown(i);
  };
  const card = "w-full min-w-0 shrink-0 snap-start lg:w-auto";
  return (
    <div className="border-t border-zinc-800/60">
      <div ref={strip} id="context-strip" data-testid="context-strip" onScroll={onScroll}
        className="flex max-h-[calc(15vh-1.5rem-1px)] snap-x snap-mandatory overflow-auto [scrollbar-width:none] sm:max-h-[55vh] lg:grid lg:grid-cols-2 lg:gap-x-4 lg:snap-none">
        <div ref={fngCard} data-testid="context-card" className={card}><FearGreedPanel port={port} /></div>
        <div ref={domCard} data-testid="context-card" className={card}><DominancePanel port={port} /></div>
      </div>
      <div role="group" aria-label={t("ctx.cards")} className="flex justify-center gap-1 lg:hidden">
        {[t("fng.toggle"), t("dom.title")].map((name, i) => (
          <button key={i} type="button" data-testid="context-dot" aria-label={name} title={name} aria-current={shown === i ? "true" : undefined} onClick={() => go(i)}
            className="inline-flex h-6 w-6 items-center justify-center rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400">
            <span aria-hidden="true" className={`block h-2 w-2 rounded-full ${shown === i ? "bg-cyan-400" : "bg-zinc-600"}`} />
          </button>
        ))}
      </div>
    </div>
  );
}
