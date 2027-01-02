"use client";

/**
 * Canonical rsL brand block (kit brandBlockHTML): logo → "rsL Confluence Terminal" → "by rsLozano" → build stamp.
 * Fixed order, dir="ltr", never translated (identity skill §2.3). The kit escapes every string it emits.
 * v2.12 (owner Amendment A1, 2 Jan 2027): the new app logo replaces the kit's monogram; the words are the kit's, unchanged
 * (packages/core untouched). `logo={false}` where the logo already sits beside the block (the title bar's icon slot);
 * `animate` plays the logo's intro when the block opens (splash).
 */
import { useMemo } from "react";
import { brandBlockHTML } from "@rsl/core-kit/core/rsl-brand.js";
import { AppLogo } from "@/components/app-logo";
import { APP } from "../app-info";

export function BrandBlock({ large = false, className = "", logo = true, animate = false }: { large?: boolean; className?: string; logo?: boolean; animate?: boolean }) {
  // The kit's block is `<div class="rsl-brand" dir="ltr"><svg class="rsl-mono">…</svg><div class="rsl-brand-text">…</div></div>`;
  // only its words are kept.
  const words = useMemo(() => {
    const html = brandBlockHTML({ name: APP.name, version: APP.version, year: APP.year, build: APP.build });
    const i = html.indexOf('<div class="rsl-brand-text">');
    return html.slice(i, html.lastIndexOf("</div>"));
  }, []);
  return (
    <div className={`rsl-brand-host ${large ? "rsl-brand-host--large" : ""} ${className}`}>
      <div className="rsl-brand" dir="ltr">
        {logo && <AppLogo size={32} className="rsl-logo" intro={animate} />}
        <div className="contents" dangerouslySetInnerHTML={{ __html: words }} />
      </div>
    </div>
  );
}
