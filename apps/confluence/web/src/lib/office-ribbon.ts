/**
 * office-ribbon.ts — v2.12 (WP53): the Office-style shell's tabs, groups, commands and File page, built from the page's
 * live state and its existing handlers (spec "Command placement"). Pure: no window, no React. Labels, aria-labels,
 * enabled/active and menus are getters over get(), so the kit's refresh() shows the current state without a rebuild.
 * Every command calls the handler the old header control called; nothing here changes what a command does.
 */
import type { OfficeCmd, OfficeFilePage, OfficeMenuItem, OfficeTab } from "./office-kit";

export type AboutSection = "top" | "identity" | "help" | "backup" | "cloud" | "updates" | "languages" | "coffee" | "licences" | "thanks";
type Opt = { value: string; label: string };
type Mode = "full" | "tabs" | "auto";
type Line = "classic" | "single";
type ThemePref = "system" | "light" | "dark";

export interface RibbonState {
  loading: boolean; profileReady: boolean; autoRefresh: boolean;
  timeframe: string; timeframes: Opt[];
  dataSource: string; sources: Opt[];
  quote: string; quoteModes: Opt[];
  assetClass: string; assetClasses: Opt[];
  universeLimit: number;
  displayPref: string; currencies: Opt[];
  fngOpen: boolean; themePref: ThemePref;
  lang: string; languages: { code: string; label: string }[];
  reversalCount: number;
  mode: Mode; line: Line; narrow: boolean;
  /** File page (Info and About pages): workspace name, build stamp ("2.12.0 (build …)") and the contact link. */
  workspace: string; build: string; contactHref: string;
  /** File › About page logo (inline SVG from app-icon.ts; ids unique on the page). */
  aboutIconSvg?: string;
}
export interface RibbonActions {
  refresh(): void; toggleAuto(): void;
  setTimeframe(v: string): void; setDataSource(v: string): void; setQuote(v: string): void; setAssetClass(v: string): void; setUniverse(n: number): void;
  setCurrency(v: string): void; openRates(): void; toggleFng(): void; openRadar(): void;
  openLedger(): void; openPaper(): void; openReversal(): void;
  setTheme(p: ThemePref): void; setLang(code: string): void; setMode(p: { mode?: Mode; line?: Line }): void; toggleExpand(): void;
  openAbout(s: AboutSection): void; openPrivateApi(): void; openHelp(): void; openTour(): void; openHowScoring(): void;
}
type T = (k: string, v?: Record<string, unknown>) => string;
type Get = () => { s: RibbonState; a: RibbonActions; t: T };

/** The kit's English literals → catalog keys (spec "Constraints": kit strings in all catalogs). */
export const KIT_STRINGS: Record<string, string> = {
  "File": "shell.kit.file", "Back": "shell.kit.back", "Ribbon": "shell.kit.ribbon", "Ribbon display options": "shell.kit.ribbonOptions",
  "Show the ribbon": "shell.kit.showRibbon", "Always show ribbon": "shell.kit.always", "Show tabs only": "shell.kit.tabsOnly",
  "Full-screen mode": "shell.kit.fullScreen", "Classic ribbon": "shell.kit.classic", "Single line ribbon": "shell.kit.single",
};
/** The kit's `t`: its own literals and `shell.*` keys (a command's `why`) through the catalog; any other text is already translated. */
export const shellT = (t: (k: string) => string) => (s: string): string => (KIT_STRINGS[s] ? t(KIT_STRINGS[s]) : /^shell\.[A-Za-z.]+$/.test(s) ? t(s) : s);

/** Desktop native menu ids that open About at a section (spec "desktop menu items keep calling the same handlers"). */
export function menuAboutSection(menuId: string): AboutSection | null {
  if (menuId === "about" || menuId === "settings") return "top";
  if (menuId.startsWith("backup.")) return "backup";
  return null;
}

/** 24-unit line icons (lucide-style path data) for the kit's `icons` option. */
export const RIBBON_ICONS: Record<string, string> = {
  clock: "M12 3a9 9 0 100 18 9 9 0 000-18zM12 7v5l3 2",
  source: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  coins: "M9 5a6 6 0 100 12A6 6 0 009 5zM14.5 7.2A6 6 0 1115 19",
  layers: "M12 3l9 5-9 5-9-5zM3 13l9 5 9-5",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  refresh: "M21 12a9 9 0 01-15.5 6.2L3 16M3 12a9 9 0 0115.5-6.2L21 8M21 3v5h-5M3 21v-5h5",
  zap: "M13 2L3 14h9l-1 8 10-12h-9z",
  search: "M11 4a7 7 0 100 14 7 7 0 000-14zM21 21l-4.3-4.3",
  chart: "M3 3v18h18M8 17v-6M13 17V7M18 17v-4",
  flask: "M9 3h6M10 3v6l-5.5 10a1.5 1.5 0 001.3 2h12.4a1.5 1.5 0 001.3-2L14 9V3M7 15h10",
  bell: "M6 8a6 6 0 0112 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 003.4 0",
  sliders: "M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6",
  gauge: "M12 14l4-4M3.3 19a10 10 0 1117.4 0",
  radar: "M12 12l7-7M19.1 4.9A10 10 0 1022 12M16.2 7.8A6 6 0 1018 12M12 12h.01",
  money: "M12 2v20M17 6H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6",
  swap: "M7 4L3 8l4 4M3 8h18M17 20l4-4-4-4M21 16H3",
  globe: "M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18",
  expand: "M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7",
  user: "M19 21v-2a4 4 0 00-4-4H9a4 4 0 00-4 4v2M12 3a4 4 0 100 8 4 4 0 000-8z",
  cloud: "M17.5 19H9a7 7 0 116.7-9h1.8a4.5 4.5 0 010 9z",
  key: "M15 3a6 6 0 00-5.6 8.2L3 17.6V21h3.4v-2h2v-2h2l1.4-1.4A6 6 0 1015 3zM16.5 7.5h.01",
  help: "M12 3a9 9 0 100 18 9 9 0 000-18zM9.1 9a3 3 0 015.8 1c0 2-3 3-3 3M12 17h.01",
};

const cur = (opts: Opt[], v: string) => opts.find((o) => o.value === v)?.label ?? v;

export function buildRibbon(get: Get): { tabs: OfficeTab[]; filePages: OfficeFilePage[] } {
  const S = () => get().s, A = () => get().a, t: T = (k, v) => get().t(k, v);
  const pick = (opts: () => Opt[], value: () => string, set: (v: string) => void) => (): OfficeMenuItem[] =>
    opts().map((o) => ({ label: o.label, checked: o.value === value(), run: () => set(o.value) }));
  const scanCmd = (id: string, key: string, icon: string, opts: () => Opt[], value: () => string, set: (v: string) => void, extra: Partial<OfficeCmd> = {}): OfficeCmd => ({
    id, icon, testid: `rb-${id}`, menu: pick(opts, value, set),
    get label() { return cur(opts(), value()); },
    get ariaLabel() { return `${t(key)}: ${cur(opts(), value())}`; },
    ...extra,
  });
  const universes = () => [25, 50, 100, 200].map((n) => ({ value: String(n), label: t("ctl.top", { n }) }));
  const slot = (id: string, key: string): OfficeCmd => ({ id, slot: true, get label() { return t(key); } });
  const group = (key: string, icon: string, cmds: OfficeCmd[]) => ({ icon, cmds, get label() { return t(key); } });
  const tab = (id: string, key: string, groups: ReturnType<typeof group>[]): OfficeTab => ({ id, groups, get label() { return t(key); } });
  const themes: ThemePref[] = ["system", "light", "dark"];

  const tabs: OfficeTab[] = [
    tab("home", "shell.tab.home", [
      group("shell.grp.scan", "clock", [
        scanCmd("timeframe", "ctl.timeframe", "clock", () => S().timeframes, () => S().timeframe, (v) => A().setTimeframe(v)),
        scanCmd("source", "ctl.source", "source", () => S().sources, () => S().dataSource, (v) => A().setDataSource(v)),
        scanCmd("quote", "ctl.quote", "coins", () => S().quoteModes, () => S().quote, (v) => A().setQuote(v), { enabled: () => S().quoteModes.length >= 2 }),
        scanCmd("assetClass", "ctl.assetClass", "layers", () => S().assetClasses, () => S().assetClass, (v) => A().setAssetClass(v)),
        scanCmd("universe", "ctl.universe", "list", universes, () => String(S().universeLimit), (v) => A().setUniverse(Number(v))),
      ]),
      group("shell.grp.run", "refresh", [
        { id: "refresh", icon: "refresh", big: 1, testid: "rb-refresh", why: "shell.why.loading", enabled: () => !S().loading, run: () => A().refresh(),
          get label() { return t("ctl.refresh"); }, get ariaLabel() { return t("ctl.refresh"); } },
        { id: "auto", icon: "zap", testid: "rb-auto", active: () => S().autoRefresh, run: () => A().toggleAuto(),
          // The visible label is the accessible name (WCAG 2.5.3), Auto / Manual as on the old header button.
          get label() { return S().autoRefresh ? t("ctl.auto") : t("ctl.manual"); }, get ariaLabel() { return S().autoRefresh ? t("ctl.auto") : t("ctl.manual"); } },
      ]),
      group("shell.grp.find", "search", [slot("filter", "ctl.filterLabel"), slot("watch", "ctl.watchLabel"), slot("watchlists", "shell.grp.find"), slot("saved", "shell.grp.find")]),
    ]),
    tab("desk", "shell.tab.desk", [
      group("shell.grp.journal", "chart", [
        { id: "ledger", icon: "chart", big: 1, testid: "rb-ledger", run: () => A().openLedger(),
          get label() { return t("ctl.ledgerShort"); }, get ariaLabel() { return `${t("ctl.ledgerShort")} — ${t("ctl.ledger")}`; } },
        { id: "paper", icon: "flask", big: 1, testid: "rb-paper", run: () => A().openPaper(),
          get label() { return t("paper.toolbar"); }, get ariaLabel() { return `${t("paper.toolbar")} — ${t("paper.title")}`; } },
      ]),
      group("shell.grp.alerts", "bell", [
        slot("inbox", "shell.grp.alerts"),
        { id: "reversal", icon: "bell", testid: "rb-reversal", run: () => A().openReversal(),
          get label() { return t("ctl.alerts", { count: S().reversalCount }); }, get ariaLabel() { return t("ctl.alerts", { count: S().reversalCount }); } },
      ]),
      group("shell.grp.scoring", "sliders", [slot("profile", "shell.grp.scoring")]),
    ]),
    tab("market", "shell.tab.market", [
      group("shell.grp.context", "gauge", [
        { id: "fng", icon: "gauge", testid: "rb-fng", active: () => S().fngOpen, run: () => A().toggleFng(), get label() { return t("shell.cmd.fng"); } },
        { id: "radar", icon: "radar", testid: "rb-radar", run: () => A().openRadar(), get label() { return t("shell.cmd.radar"); } },
      ]),
      group("shell.grp.money", "money", [
        scanCmd("currency", "ctl.currency", "money", () => S().currencies, () => S().displayPref, (v) => A().setCurrency(v), { testid: "rb-currency" }),
        { id: "rates", icon: "swap", testid: "fx-sources-open", run: () => A().openRates(), get label() { return t("shell.cmd.rates"); } },
      ]),
    ]),
    tab("view", "shell.tab.view", [
      group("shell.grp.appearance", "theme", [
        { id: "theme", icon: "theme", testid: "rb-theme", get label() { return t("shell.cmd.theme"); },
          menu: () => themes.map((p) => ({ label: t(`theme.${p}`), checked: S().themePref === p, run: () => A().setTheme(p) })) },
        { id: "language", icon: "globe", testid: "rb-language", get label() { return t("shell.cmd.language"); },
          menu: () => S().languages.map((l) => ({ label: l.label, checked: l.code === S().lang, run: () => A().setLang(l.code) })) },
        { id: "ribbonOptions", icon: "settings", testid: "rb-ribbon-options", get label() { return t("shell.cmd.ribbonOptions"); },
          menu: () => {
            const s = S(), items: (OfficeMenuItem | "-")[] = ([["shell.kit.always", "full"], ["shell.kit.tabsOnly", "tabs"], ["shell.kit.fullScreen", "auto"]] as const)
              // A phone folds the ribbon like "Show tabs only" whatever is stored (ADR-0032 (f)), so it offers no "Always show ribbon".
              .filter(([, mode]) => !(s.narrow && mode === "full"))
              .map(([k, mode]) => ({ label: t(k), checked: s.mode === mode, run: () => A().setMode({ mode }) }));
            if (s.narrow) return items;
            return items.concat(["-", ...([["shell.kit.classic", "classic"], ["shell.kit.single", "single"]] as const)
              .map(([k, line]) => ({ label: t(k), checked: s.line === line, run: () => A().setMode({ line }) }))]);
          } },
      ]),
      group("shell.grp.layout", "expand", [
        { id: "expand", icon: "expand", testid: "rb-expand", active: () => S().mode === "auto", run: () => A().toggleExpand(), get label() { return t("shell.cmd.expand"); } },
      ]),
    ]),
  ];

  const page = (id: string, icon: string, run: () => void): OfficeFilePage => ({ id, icon, run, get label() { return t(`shell.file.${id}`); } });
  const act = (el: HTMLElement) => {
    el.onclick = (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
      if (b) fileAction(b.dataset.act ?? "", A());
    };
  };
  const filePages: OfficeFilePage[] = [
    { id: "info", icon: "info", get label() { return t("shell.file.info"); }, render: (el) => { el.innerHTML = infoPageHtml(S(), t, escHtml); act(el); } },
    page("identity", "user", () => A().openAbout("identity")),
    page("backup", "save", () => A().openAbout("backup")),
    page("cloud", "cloud", () => A().openAbout("cloud")),
    page("api", "key", () => A().openPrivateApi()),
    page("help", "help", () => A().openHelp()),
    page("settings", "settings", () => A().openAbout("top")),
    page("languages", "globe", () => A().openAbout("languages")),
    { id: "about", icon: "info", end: 1, get label() { return t("shell.file.about"); }, render: (el) => { el.innerHTML = aboutPageHtml(S(), t, escHtml, S().aboutIconSvg ?? ""); act(el); } },
  ];
  return { tabs, filePages };
}

/** Same escaping as the kit's OfficeShell.esc. */
const escHtml = (s: unknown) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");

/** A File-page button's action: the same handlers the rail entries and the old header buttons call. */
export function fileAction(id: string, a: RibbonActions): void {
  const about: Record<string, AboutSection> = { identity: "identity", backup: "backup", cloud: "cloud", settings: "top", languages: "languages", about: "top", coffee: "coffee", licences: "licences", thanks: "thanks", updates: "updates" };
  if (about[id]) a.openAbout(about[id]);
  else if (id === "api") a.openPrivateApi();
  else if (id === "help") a.openHelp();
  else if (id === "tour") a.openTour();
  else if (id === "howScoring") a.openHowScoring();
}

const btn = (act: string, label: string, esc: (s: unknown) => string, extra = "") =>
  `<button type="button" class="o-btn ct-file-btn" data-act="${act}"${extra}>${esc(label)}</button>`;

/** File › Info: build, workspace and every other entry as a button. */
export function infoPageHtml(s: RibbonState, t: T, esc: (s: unknown) => string): string {
  return `<dl class="ct-file-facts"><dt>${esc(t("shell.info.workspace"))}</dt><dd><bdi>${esc(s.workspace)}</bdi></dd>`
    + `<dt>${esc(t("shell.info.version"))}</dt><dd><bdi class="o-code">${esc(s.build)}</bdi></dd></dl>`
    + `<div class="ct-file-acts">`
    + btn("identity", t("shell.file.identity"), esc) + btn("backup", t("shell.file.backup"), esc) + btn("cloud", t("shell.file.cloud"), esc)
    + btn("api", t("shell.file.api"), esc) + btn("help", t("help.open"), esc, ' data-testid="help-open"') + btn("tour", t("about.tour"), esc)
    + btn("howScoring", t("hsw.title"), esc) + btn("settings", t("shell.file.settings"), esc) + btn("languages", t("shell.file.languages"), esc)
    + btn("about", t("shell.file.about"), esc) + `</div>`;
}

/** File › About (the end entry): icon, brand, build, About-section buttons, contact; the credit last. Brand strings untranslated. */
export function aboutPageHtml(s: RibbonState, t: T, esc: (s: unknown) => string, iconSvg: string): string {
  return `<div class="ct-file-about">${iconSvg ? `<div class="ct-file-icon">${iconSvg}</div>` : ""}<p class="ct-file-brand">rsL Confluence Terminal</p>`
    + `<p class="o-code ct-file-build">${esc(s.build)}</p><div class="ct-file-acts">`
    + btn("about", t("shell.about.app"), esc)
    + `<a class="o-btn ct-file-btn" href="${esc(s.contactHref)}">${esc(t("ctl.contact"))}</a>`
    + btn("coffee", t("shell.about.coffee"), esc) + btn("licences", t("about.licences"), esc) + btn("thanks", t("about.thanks"), esc)
    + btn("updates", t("about.updates"), esc) + `</div><p class="ct-file-credit">by rsLozano</p></div>`;
}
