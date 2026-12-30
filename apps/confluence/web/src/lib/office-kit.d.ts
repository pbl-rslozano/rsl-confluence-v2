/** Types of the vendored Office-style shell kit (office-kit.js → window.OfficeShell). v2.12 (WP53), ADR-0032. */
export interface OfficeMenuItem { label: string; sub?: string; checked?: boolean; disabled?: boolean; run: () => void }
export interface OfficeCmd {
  id: string;
  label: string;
  icon?: string;
  big?: 0 | 1;
  run?: () => void;
  menu?: () => (OfficeMenuItem | "-")[];
  enabled?: () => boolean;
  why?: string;
  active?: () => boolean;
  /** ADR-0032 (a): an app-owned node (`api.slot(id)`) sits where the button would be. */
  slot?: true;
  /** ADR-0032 (b): written as data-testid / aria-label on the button (never on a pop-up copy). */
  testid?: string;
  ariaLabel?: string;
}
export interface OfficeGroup { label: string; icon?: string; cmds: OfficeCmd[] }
export interface OfficeTab { id: string; label: string; groups: OfficeGroup[] }
export interface OfficeFilePage { id: string; label: string; icon: string; render?: (el: HTMLElement) => void; run?: () => void; end?: 1 }
export type OfficeMode = "full" | "tabs" | "auto";
export type OfficeLine = "classic" | "single";
export interface OfficeShellApi {
  refresh(): void;
  showTab(id: string): void;
  openFile(id?: string): void;
  menu(b: HTMLElement, items: (OfficeMenuItem | "-")[]): void;
  icon(name: string): string;
  setMode(p: { mode?: OfficeMode; line?: OfficeLine; before?: "full" | "tabs" }): void;
  /** ADR-0032 (a): the node of a slot command, the tab-row slot or a title-bar slot (created once, kept for the visit). */
  slot(id: string): HTMLElement | null;
}
export interface OfficeMountOptions {
  storageKey: string;
  t?: (s: string) => string;
  icons?: Record<string, string>;
  titleHtml: string;
  tabsSlot?: string;
  tabs: OfficeTab[];
  filePages: OfficeFilePage[];
}
export interface OfficeShellGlobal { mount(o: OfficeMountOptions): OfficeShellApi; esc(s: unknown): string }
declare global { interface Window { OfficeShell?: OfficeShellGlobal } }
