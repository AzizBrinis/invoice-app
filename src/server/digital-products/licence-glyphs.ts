/**
 * Font-independent symbols for the licence PDFs.
 *
 * Production renders with @sparticuz/chromium, whose only font is Open Sans.
 * Open Sans has no arrows (→ ↗) or dingbats (✓), so those characters print as
 * empty boxes. Use these inline SVGs (or the CSS data URIs) instead of typing
 * the characters; `tests/licence-glyphs.test.ts` guards against regressions.
 */

const svg = (paths: string, strokeWidth = 2.2) =>
  `<svg class="lg" width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:inline-block;vertical-align:-.14em">${paths}</svg>`;

/** → */
export const ARROW_RIGHT_SVG = svg(`<path d="M4 12h15"/><path d="m13 6 6 6-6 6"/>`);
/** ↗ */
export const ARROW_UP_RIGHT_SVG = svg(`<path d="M7 17 17 7"/><path d="M8 7h9v9"/>`);

const cssDataUri = (paths: string, color: string, strokeWidth: number) =>
  `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`,
  )}")`;

/** ✓ as a CSS background-image value. */
export const checkCssUrl = (color: string, strokeWidth = 3) =>
  cssDataUri(`<path d="m4 12.5 5 5L20 6.5"/>`, color, strokeWidth);
/** ↗ as a CSS background-image value. */
export const arrowUpRightCssUrl = (color: string, strokeWidth = 2.4) =>
  cssDataUri(`<path d="M7 17 17 7"/><path d="M8 7h9v9"/>`, color, strokeWidth);
