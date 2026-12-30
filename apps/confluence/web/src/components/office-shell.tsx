"use client";

/**
 * office-shell.tsx — v2.12 (WP53): React host of the Office-style shell kit (src/lib/office-kit.js, ADR-0032).
 * The kit is plain script, mounted once on an empty <div id="office"> that React never re-renders (skill: "For React,
 * keep the kit as plain script"). React-owned controls (brand, workspace, chip, language menu, Filter, Watch, the
 * popovers, the stats strip) are portalled into the kit's slot nodes, so their state, handlers and test ids are the
 * same components as before. refresh() runs after the state that labels, enabled() and active() read changes — never on
 * scan progress (each refresh rebuilds the ribbon and re-runs fit()).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { OfficeShellApi } from "@/lib/office-kit";
import { buildRibbon, RIBBON_ICONS, shellT } from "@/lib/office-ribbon";
import { RIBBON_KEY, seedRibbonStore } from "@/lib/office-ribbon-store";

/** The title bar: app icon, brand block, workspace name, workspace chip, language menu (all React portals). Static (never a function). */
export const TITLE_HTML = '<div data-slot="icon"></div><div data-slot="brand"></div><div class="o-doc"><div data-slot="ws"></div></div><div data-slot="chip"></div><div data-slot="lang"></div>';
export const OFFICE_NARROW_QUERY = "(max-width: 860.98px)";

const FLAG_KEY = "ct-office-shell";
/** Temporary (removed at the cut-over, Task 11): the shell renders only with localStorage["ct-office-shell"] = "1". */
export function useOfficeShellFlag(): boolean {
  return useSyncExternalStore(
    (onChange) => { window.addEventListener("storage", onChange); return () => window.removeEventListener("storage", onChange); },
    () => { try { return localStorage.getItem(FLAG_KEY) === "1"; } catch { return false; } },
    () => false,
  );
}

const safeStorage = (): Storage | null => { try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; } };

type Get = Parameters<typeof buildRibbon>[0];
/** Mounts the kit once (after `enabled` turns true) and refreshes it whenever one of `deps` changes. */
export function useOfficeShell(get: Get, deps: unknown[], enabled = true): OfficeShellApi | null {
  const getRef = useRef(get);
  useEffect(() => { getRef.current = get; });
  const [shell, setShell] = useState<OfficeShellApi | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void (async () => {
      // Loaded here, never at the top: the IIFE assigns window.OfficeShell when evaluated, and next build prerenders page.tsx in Node.
      await import("@/lib/office-kit.js");
      if (!alive || !window.OfficeShell || !document.getElementById("office")) return;
      seedRibbonStore(safeStorage()); // the kit reads only storage; without this it would start on the 96 px classic ribbon
      const model = buildRibbon(() => getRef.current());
      setShell(window.OfficeShell.mount({
        storageKey: RIBBON_KEY, t: shellT((k) => getRef.current().t(k)), icons: RIBBON_ICONS, titleHtml: TITLE_HTML, tabsSlot: "tabs",
        tabs: model.tabs, filePages: model.filePages,
      }));
    })();
    return () => { alive = false; };
  }, [enabled]);
  // After the portals first mount (they render in the commit that sets `shell`), so fit() measures their content.
  useEffect(() => { if (shell) shell.refresh(); }, [shell]);
  const key = deps.map((d) => (typeof d === "object" ? JSON.stringify(d) : String(d))).join("\u0001");
  useEffect(() => { if (shell) shell.refresh(); }, [shell, key]);
  return shell;
}

export const OfficeShellContext = createContext<OfficeShellApi | null>(null);

/** Renders children into the kit's slot node `id` (looked up once per shell; the node itself never changes). */
export function OfficeSlot({ id, children }: { id: string; children: React.ReactNode }): React.ReactPortal | null {
  const shell = useContext(OfficeShellContext);
  const node = useMemo(() => (shell ? shell.slot(id) : null), [shell, id]);
  return node ? createPortal(children, node) : null;
}

/** The kit's display mode, read from #office's class (the kit's own Ribbon display options menu writes it too). */
export const officeModeNow = (): "full" | "tabs" | "auto" => {
  const c = typeof document === "undefined" ? null : document.getElementById("office")?.classList;
  return c?.contains("auto") ? "auto" : c?.contains("tabs") ? "tabs" : "full";
};
export function useOfficeMode(shellArg?: OfficeShellApi | null): "full" | "tabs" | "auto" {
  const ctx = useContext(OfficeShellContext);
  const shell = shellArg ?? ctx; // the page that provides the context passes its shell
  const subscribe = useCallback((onChange: () => void) => {
    const el = typeof document === "undefined" ? null : document.getElementById("office");
    if (!el || !shell) return () => {};
    const mo = new MutationObserver(onChange);
    mo.observe(el, { attributes: true, attributeFilter: ["class"] });
    return () => mo.disconnect();
  }, [shell]);
  return useSyncExternalStore(subscribe, officeModeNow, () => "full");
}
