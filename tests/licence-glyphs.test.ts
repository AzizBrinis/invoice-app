import { describe, expect, it } from "vitest";
import { ALL_DIGITAL_PRODUCT_VARIANTS } from "@/lib/digital-products/catalog";
import { DEFAULT_SELLER_BRANDING } from "@/server/digital-products/kaspersky-licence-html";
import { buildLicenceDocumentHtml } from "@/server/digital-products/licences";

/**
 * Production PDFs are printed by @sparticuz/chromium, whose only font is Open
 * Sans. Any character outside its coverage (arrows, check marks, emoji…) prints
 * as an empty box. Use the SVGs in licence-glyphs.ts instead.
 */
const OPEN_SANS_SAFE = /^[\u0020-\u007e\u00a0-\u00ff\u0152\u0153\u2009\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026\u2039\u203a\u20ac\s]$/u;

function printedText(html: string) {
  const css = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("");
  // CSS `content: "…"` strings are printed too.
  const cssContent = [...css.matchAll(/content:\s*"([^"]*)"/g)].map((m) => m[1]).join("");
  const body = html
    .replace(/<style>[\s\S]*?<\/style>/g, "")
    .replace(/<svg[\s\S]*?<\/svg>/g, "")
    .replace(/<[^>]+>/g, "");
  return body + cssContent;
}

describe("licence documents only use characters available in the production font", () => {
  for (const variant of ALL_DIGITAL_PRODUCT_VARIANTS) {
    it(variant.sku, () => {
      const html = buildLicenceDocumentHtml({
        variant,
        codes: ["BCDFGHJKMPQRTVWXY2346789B"],
        activationRegion: "Maghreb",
        useBefore: "2027-01-01",
        seller: DEFAULT_SELLER_BRANDING,
      });
      const unsafe = [...new Set([...printedText(html)].filter((char) => !OPEN_SANS_SAFE.test(char)))];
      expect(unsafe.map((char) => `U+${char.codePointAt(0)!.toString(16).toUpperCase()} ${char}`)).toEqual([]);
    });
  }
});
