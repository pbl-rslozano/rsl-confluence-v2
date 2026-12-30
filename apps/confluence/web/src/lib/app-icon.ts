/**
 * app-icon.ts — v2.12 (WP53/WP54, spec calls 8 and 10): the new app icon as inline SVG, for the title bar, About, the
 * Help Centre, the File page and the printable reports. Copied from the masters in docs/brand/logo-2026-12/ (icon.svg;
 * icon-small.svg for 16/32 px). No XML prolog, no xmlns, no URL other than a page-local gradient reference.
 */
// docs/brand/logo-2026-12/icon.svg, without the <svg> wrapper (app-icon.test.mjs compares the shapes with the master).
const ICON_BODY = `<defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#F5F8FF"/><stop offset="1" stop-color="#E6EEFF"/></linearGradient></defs>`
  + `<g id="icon"><rect id="background" width="512" height="512" rx="112" fill="url(#bg)"/>`
  + `<g id="arcs" fill="none" stroke-width="38" stroke-linecap="round">`
  + `<path id="arc-outer" d="M348 107A184 184 0 1 0 348 405" stroke="#1466DF"/>`
  + `<path id="arc-middle" d="M320 161A124 124 0 1 0 320 351" stroke="#4F46E5"/>`
  + `<path id="arc-inner" d="M284 210A64 64 0 1 0 284 302" stroke="#60A5FA"/></g>`
  + `<circle id="node" cx="350" cy="256" r="40" fill="#0B1B33"/>`
  + `<g id="bars" fill="#1466DF"><rect x="404" y="236" width="22" height="40" rx="8"/><rect x="434" y="210" width="22" height="66" rx="8"/><rect x="464" y="182" width="22" height="94" rx="8"/></g></g>`;

/** The icon with every id (and its url(#…) reference) prefixed `cti-<prefix>-`. Pass a prefix unique on the page
 *  (React useId()): a first copy inside display:none stops a later copy's gradient from painting. */
export function appIconSvg(prefix: string): string {
  const p = `cti-${prefix.replace(/[^A-Za-z0-9_-]/g, "")}-`;
  const body = ICON_BODY.replace(/\bid="([^"]+)"/g, `id="${p}$1"`).replace(/url\(#([^)]+)\)/g, `url(#${p}$1)`);
  return `<svg viewBox="0 0 512 512" aria-hidden="true" focusable="false">${body}</svg>`;
}

/** icon-small.svg (16/32 px: thicker arcs, light inner arc dropped, bars merged to two) with a flat #EEF3FF tile:
 *  no ids and no url(, so it can sit in a report any number of times. */
export const APP_ICON_SMALL_SVG = `<svg viewBox="0 0 512 512" width="16" height="16" aria-hidden="true" focusable="false">`
  + `<rect x="8" y="8" width="496" height="496" rx="108" fill="#EEF3FF" stroke="#AFC2E6" stroke-width="16"/>`
  + `<g fill="none" stroke-width="62" stroke-linecap="round"><path d="M330 96A176 176 0 1 0 330 416" stroke="#1466DF"/><path d="M292 180A92 92 0 1 0 292 332" stroke="#4F46E5"/></g>`
  + `<circle cx="318" cy="256" r="50" fill="#0B1B33"/>`
  + `<g fill="#1466DF"><rect x="392" y="220" width="40" height="72" rx="12"/><rect x="446" y="168" width="40" height="124" rx="12"/></g></svg>`;
