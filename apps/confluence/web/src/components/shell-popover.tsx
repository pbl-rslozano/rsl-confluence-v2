"use client";

/**
 * shell-popover.tsx — v2.12 (WP53): an open header popover (Watchlists, Saved scans, Alert inbox, Scoring profile)
 * rendered into <body> (ADR-0032, presentation only). In the shell its toggle sits inside the ribbon, whose groups clip
 * (`.o-groups{overflow:hidden}`, the pop-up `#oMenu{overflow:auto}`), so the same section — same content, test ids,
 * labels and handlers — is drawn in a fixed layer under its toggle (start-aligned, mirrored in RTL, kept in the
 * viewport). `data-ct-popover` tells the kit that clicks and focus inside it are inside the shell. It opens and closes
 * with its toggle as before; Esc with focus in it or on its toggle closes it too (default prevented, so the kit leaves
 * its own pop-up open); it closes when its toggle leaves the screen (another ribbon tab, a closed pop-up group).
 */
import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

export function ShellPopover({ anchor, onClose, children }: { anchor: React.RefObject<HTMLElement | null>; onClose: () => void; children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useLayoutEffect(() => {
    let frame = 0, last = "";
    const place = () => {
      const a = anchor.current, b = box.current;
      if (!b) return;
      if (!a || !a.isConnected || !a.getClientRects().length) { close.current(); return; } // its toggle is gone from the screen
      const r = a.getBoundingClientRect(), w = b.offsetWidth, h = b.scrollHeight;
      const rtl = getComputedStyle(a).direction === "rtl";
      const left = Math.max(6, Math.min(rtl ? r.right - w : r.left, innerWidth - w - 6));
      // Below its toggle, or above when that has more room; never over the toggle (it closes the popover): a long one scrolls.
      const below = innerHeight - r.bottom - 10, above = r.top - 10;
      const up = h > below && above > below;
      const room = Math.max(120, up ? above : below);
      const top = up ? Math.max(6, r.top - 4 - Math.min(h, room)) : r.bottom + 4;
      const at = `${left},${top},${room}`;
      if (at !== last) {
        last = at; b.style.left = `${left}px`; b.style.top = `${top}px`;
        const sec = b.firstElementChild as HTMLElement | null; // the popover's own section scrolls when it is longer than the room
        if (sec) { sec.style.maxHeight = `${room}px`; sec.style.overflowY = "auto"; }
      }
    };
    // Follows its toggle every frame while open (the ribbon re-lays out on refresh(), resize and pop-up moves).
    const loop = () => { place(); frame = requestAnimationFrame(loop); };
    loop();
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const f = document.activeElement;
      if (!(box.current?.contains(f) || (f && anchor.current?.contains(f)))) return;
      e.preventDefault();
      close.current();
      anchor.current?.focus();
    };
    document.addEventListener("keydown", key, true);
    return () => { cancelAnimationFrame(frame); document.removeEventListener("keydown", key, true); };
  }, [anchor]);
  return createPortal(
    <div ref={box} data-ct-popover="" className="fixed z-[93]" style={{ top: 0, left: 0 }}>
      {children}
    </div>,
    document.body,
  );
}
