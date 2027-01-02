"use client";
/**
 * help-centre.tsx — v2.11 (WP48) the in-app Help Centre: the full user manual and the FAQ, offline, in a dialog with two
 * tabs, a contents list and a search box. Opened from the header's Help button, About → User manual & FAQ, the desktop
 * menu Help → User manual, and the F1 or ? key (never while typing or while another dialog is open). The content is
 * loaded on first open from the app's own help/content.json (precached by the service worker), so it stays out of the
 * main bundle. The document text is English and left-to-right whatever the interface language (lang="en" dir="ltr").
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { HelpBlocks } from "@/components/help-blocks";
import { AppLogo } from "@/components/app-logo";
import { buildIndex, markParts, search, sections, type HelpContent } from "@/lib/help-search";
import { helpKeyAction, onHelpRequest } from "@/lib/help-request";
import { BUILD_INFO } from "@/lib/build-info";
import { useRsl } from "@/rsl/RslContext";

let cache: Promise<HelpContent> | null = null;
function loadContent(): Promise<HelpContent> {
  if (!cache) {
    cache = fetch(new URL("help/content.json", document.baseURI).href)
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json() as Promise<HelpContent>; })
      // v2.11: a page opened straight from a file (file://) cannot fetch its own files, so fall back to the copy built into
      // the app as a lazily loaded chunk (same bytes as help/content.json, checked by help-md.test.mjs).
      .catch(() => import("@/lib/help-content.generated.json").then((m) => (m.default ?? m) as unknown as HelpContent))
      .catch((e) => { cache = null; throw e; });
  }
  return cache;
}

const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || !!t.closest('[role="combobox"],[role="listbox"],[role="menu"]'));

export function HelpCentre() {
  const [req, setReq] = useState<{ returnTo: HTMLElement | null; tab: "manual" | "faq"; anchor?: string } | null>(null);
  const isOpen = useRef(false);
  useEffect(() => { isOpen.current = !!req; }, [req]);
  const focused = () => (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null);
  // v2.12 (WP53): the shell's File page (z-70, over the page) counts as an open dialog, so F1 / ? open nothing behind it.
  const dialogOpen = () => !!document.querySelector('[role="dialog"],[role="alertdialog"],#oFile:not([hidden])');
  // v2.11 minors (M-7): the desktop menu's "User manual" follows the same rule as F1 (helpKeyAction).
  useEffect(() => onHelpRequest((r) => {
    if (r.source === "menu" && helpKeyAction({ key: "F1", editable: typing(document.activeElement), dialogOpen: dialogOpen(), helpOpen: isOpen.current, source: "menu" }) !== "open") return;
    setReq({ returnTo: r.source === "menu" ? focused() : r.returnTo, tab: r.tab ?? "manual", anchor: r.anchor });
  }), []);
  // F1 or ? opens it from anywhere except fields, menus and open dialogs (the dialog itself handles Esc); F1 inside the
  // open Help Centre is swallowed so the browser does not open its own help (v2.11 minors M-6).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented) return;
      const act = helpKeyAction({ key: e.key, editable: typing(e.target), dialogOpen: dialogOpen(), helpOpen: isOpen.current, source: "key" });
      if (act === "ignore") return;
      e.preventDefault();
      if (act === "open") setReq({ returnTo: focused(), tab: "manual" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  if (!req) return null;
  return <HelpDialog key={`${req.tab}:${req.anchor ?? ""}`} initialTab={req.tab} anchor={req.anchor} returnTo={req.returnTo} onClose={() => setReq(null)} />;
}

function HelpDialog({ initialTab, anchor, returnTo, onClose }: { initialTab: "manual" | "faq"; anchor?: string; returnTo: HTMLElement | null; onClose: () => void }) {
  const { t } = useRsl();
  const [content, setContent] = useState<HelpContent | null>(null);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState(initialTab);
  const [query, setQuery] = useState("");
  // The heading to scroll to once it is rendered (after a tab switch, a contents click or a search result).
  const jump = useRef<string | null>(anchor ?? null);
  const [jumpTick, setJumpTick] = useState(0);
  const panel = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const tocMobile = useRef<HTMLDetailsElement | null>(null);

  useEffect(() => {
    let live = true;
    loadContent().then((c) => { if (live) setContent(c); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, []);

  const index = useMemo(() => (content ? buildIndex(content) : null), [content]);
  const toc = useMemo(() => (content ? sections(content.manual.blocks) : []), [content]);
  const hits = useMemo(() => (index ? search(index, query) : []), [index, query]);
  const faqIds = useMemo(() => new Set(content?.faq.items.map((i) => i.id) ?? []), [content]);

  useEffect(() => {
    const id = jump.current;
    if (!id || !content || query.trim().length >= 2) return;
    jump.current = null;
    const el = panel.current?.querySelector(`[data-help-id="${CSS.escape(id)}"]`);
    if (el instanceof HTMLElement) {
      // v2.11 minors (M-11c): an FAQ question opens in place before it is scrolled to; focus goes to its summary (the
      // disclosure button), not the heading inside it.
      const d = el.closest("details");
      if (d) d.open = true;
      el.scrollIntoView({ block: "start" });
      const sum = d?.querySelector("summary");
      if (sum instanceof HTMLElement) sum.focus({ preventScroll: true });
      else { el.setAttribute("tabindex", "-1"); el.focus({ preventScroll: true }); }
    }
  }, [jumpTick, content, tab, query]);

  const go = useCallback((kind: "manual" | "faq", id: string) => { jump.current = id; setQuery(""); setTab(kind); setJumpTick((n) => n + 1); }, []);
  const onLink = useCallback((href: string) => {
    if (!href.startsWith("#")) return;
    const id = href.slice(1);
    go(faqIds.has(id) ? "faq" : "manual", id);
  }, [faqIds, go]);

  const searching = query.trim().length >= 2;
  const showToc = tab === "manual" && !searching && toc.length > 0;
  const tocList = (
    <ul lang="en" dir="ltr" className="space-y-0.5 text-sm">
      {toc.map((s) => (
        <li key={s.id}>
          <button type="button" onClick={() => { if (tocMobile.current) tocMobile.current.open = false; go("manual", s.id); }}
            className="w-full rounded px-1.5 py-1 text-start text-zinc-300 hover:bg-zinc-800 hover:text-zinc-50">{s.title}</button>
        </li>
      ))}
    </ul>
  );
  // Final review I-2: announce state in a short status line; the panel itself is not a live region.
  const status = failed ? t("help.loadFailed") : !content ? t("help.loading")
    : searching ? (hits.length ? t("help.results", { n: hits.length }) : t("help.noResults", { value: query.trim() })) : "";
  // v2.11 minors (M-11d): WAI-ARIA tabs — each tab controls the panel, roving tabindex, ← → move between the two tabs.
  const pickTab = (k: "manual" | "faq") => { setQuery(""); setTab(k); panel.current?.scrollTo({ top: 0 }); };
  const onTabKey = (e: ReactKeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const next = tab === "manual" ? "faq" : "manual";
    pickTab(next);
    document.getElementById(`help-tab-${next}`)?.focus();
  };
  const tabBtn = (k: "manual" | "faq", label: string) => (
    <button type="button" role="tab" id={`help-tab-${k}`} aria-controls="help-tabpanel" aria-selected={tab === k && !searching} tabIndex={tab === k ? 0 : -1} data-testid={`help-tab-${k}`}
      onClick={() => pickTab(k)}
      className={`rounded-md px-3 py-1.5 text-sm ${tab === k && !searching ? "bg-zinc-800 text-zinc-50" : "text-zinc-400 hover:text-zinc-100"}`}>{label}</button>
  );

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent data-testid="help-centre" showCloseButton={false}
        onOpenAutoFocus={(e) => { e.preventDefault(); searchRef.current?.focus(); }}
        /* v2.11 minors (M-9): Esc with a search typed clears the search; Esc with an empty search closes Help. */
        onEscapeKeyDown={(e) => { if (query) { e.preventDefault(); setQuery(""); } }}
        onCloseAutoFocus={(e) => { if (returnTo?.isConnected) { e.preventDefault(); returnTo.focus(); } }}
        className="flex h-[92dvh] w-[min(100vw-1rem,64rem)] max-w-[min(100vw-1rem,64rem)] flex-col gap-3 overflow-hidden border-zinc-800 bg-zinc-900 p-4 text-zinc-100">
        <div className="flex items-start justify-between gap-2">
          <div>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold"><AppLogo size={24} testId="help-logo" />rsL Confluence Terminal · {BUILD_INFO.version} (build {BUILD_INFO.build})</DialogTitle>
            <DialogDescription className="text-xs text-zinc-400">{t("help.subtitle")}</DialogDescription>
          </div>
          <button type="button" data-testid="help-close" onClick={onClose} aria-label={t("help.close")} title={t("help.close")}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-zinc-700 text-zinc-300 hover:bg-zinc-800">×</button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="tablist" aria-label={t("help.subtitle")} onKeyDown={onTabKey} className="flex gap-1">
            {tabBtn("manual", t("help.manual"))}
            {tabBtn("faq", t("help.faq"))}
          </div>
          <input ref={searchRef} type="search" data-testid="help-search" value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder={t("help.search")} aria-label={t("help.search")}
            className="ms-auto h-9 min-w-0 flex-1 basis-56 rounded-md border border-zinc-700 bg-zinc-950 px-3 text-sm text-zinc-100 placeholder:text-zinc-500" />
        </div>
        <div className="flex min-h-0 flex-1 gap-4">
          {showToc && (
            <nav aria-label={t("help.contents")} data-testid="help-toc" tabIndex={0} className="hidden w-56 shrink-0 overflow-y-auto border-e border-zinc-800 pe-2 md:block">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-500">{t("help.contents")}</p>
              {tocList}
            </nav>
          )}
          <div className="relative flex min-w-0 flex-1 flex-col gap-2">
          {showToc && (
            <details ref={tocMobile} data-testid="help-toc-mobile" className="max-h-[45%] shrink-0 overflow-y-auto rounded-md border border-zinc-800 px-2 py-1 md:hidden">
              <summary className="cursor-pointer py-1 text-sm font-semibold text-zinc-200">{t("help.contents")}</summary>
              <nav aria-label={t("help.contents")}>{tocList}</nav>
            </details>
          )}
          <p role="status" data-testid="help-status" className="sr-only">{status}</p>
          <div ref={panel} id="help-tabpanel" role="tabpanel" aria-labelledby={`help-tab-${tab}`} data-testid="help-panel" lang="en" dir="ltr" tabIndex={0} className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden pe-1 text-sm [overflow-wrap:anywhere]">
            {failed ? <p className="text-amber-300">{t("help.loadFailed")}</p>
              : !content ? <p className="text-zinc-400">{t("help.loading")}</p>
              : searching ? (
                hits.length === 0 ? <p className="text-zinc-400">{t("help.noResults", { value: query.trim() })}</p> : (
                  <ul data-testid="help-results" className="space-y-1">
                    {hits.map((h) => (
                      <li key={`${h.kind}:${h.id}`}>
                        <button type="button" onClick={() => go(h.kind, h.id)} data-kind={h.kind}
                          className="w-full rounded-md border border-zinc-800 px-3 py-2 text-start hover:bg-zinc-800">
                          <span className="block text-xs text-zinc-500">{h.kind === "faq" ? t("help.faq") : t("help.manual")}</span>
                          <span className="block font-medium text-zinc-100">{markParts(h.title, query).map((m, i) => (m.mark ? <mark key={i} className="rounded-sm bg-amber-300/30 text-amber-100">{m.text}</mark> : m.text))}</span>
                          <span className="block text-xs text-zinc-400">{markParts(h.snippet, query).map((m, i) => (m.mark ? <mark key={i} className="rounded-sm bg-amber-300/30 text-amber-100">{m.text}</mark> : m.text))}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )
              )
              : tab === "manual" ? <HelpBlocks blocks={content.manual.blocks} onLink={onLink} />
              : (
                <div data-testid="help-faq">
                  {content.faq.items.map((it, k) => (
                    <section key={it.id} className="border-b border-zinc-800 py-2 last:border-b-0">
                      {(k === 0 || content.faq.items[k - 1].topic !== it.topic) && <p className="mt-1 mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-500">{it.topic}</p>}
                      {/* v2.11 minors (M-11c, owner decision): each question opens in place (native disclosure); all closed at start. */}
                      <details data-testid="help-faq-item" className="group">
                        <summary className="cursor-pointer rounded py-1 text-zinc-50 hover:text-cyan-200">
                          <h3 data-help-id={it.id} className="inline scroll-mt-2 font-semibold">{it.q}</h3>
                        </summary>
                        <div className="ps-4"><HelpBlocks blocks={it.a} onLink={onLink} /></div>
                      </details>
                    </section>
                  ))}
                </div>
              )}
          </div>
          {content && !searching && (
            <button type="button" data-testid="help-top" onClick={() => { panel.current?.scrollTo({ top: 0 }); panel.current?.focus({ preventScroll: true }); }}
              className="absolute bottom-2 end-3 rounded-full border border-zinc-700 bg-zinc-900/90 px-3 py-1 text-xs text-zinc-200 shadow hover:bg-zinc-800">↑ {t("help.top")}</button>
          )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
