import { describe, expect, it } from "vitest";
import {
  codeFormatForSku,
  DIGITAL_PRODUCT_FAMILIES,
  DIGITAL_PRODUCT_SKUS,
  familyOfSku,
  getDigitalProductVariant,
  isFamilySku,
  variantDurationLabel,
  variantGroup,
} from "@/lib/digital-products/catalog";
import { KASPERSKY_SKUS } from "@/lib/digital-products/kaspersky-catalog";
import {
  formatLicenceCode,
  isValidLicenceCode,
  OFFICE_CODE_FORMAT,
  parseLicenceCodeInput,
  WINDOWS_CODE_FORMAT,
} from "@/lib/digital-products/licence-code-format";
import { getOfficeVariant, OFFICE_PRO_PLUS_2021_SKU } from "@/lib/digital-products/office-catalog";
import { licenceApiPayloadSchema } from "@/server/digital-products/api";
import { digitalOrderPayloadSchema } from "@/server/digital-products/fulfilment";
import { DEFAULT_SELLER_BRANDING } from "@/server/digital-products/kaspersky-licence-html";
import { buildLicenceDocumentHtml, licencePdfFilename, parseLicenceRequest } from "@/server/digital-products/licences";
import { buildOfficeLicenceHtml } from "@/server/digital-products/office-licence-html";
import { licenceStockPayloadSchema } from "@/server/digital-products/stock-api";
import { buildPayload } from "./fixtures/prestashop-order";

const KEY_A = "BCDFGHJKMPQRTVWXY2346789B"; // 25 chars, fake
const KEY_B = "HJKMPQRTVWXY2346789BCDFGH";

describe("Office Pro Plus 2021 catalogue", () => {
  it("is appended to the registry without changing the existing SKUs", () => {
    expect(DIGITAL_PRODUCT_SKUS).toEqual([
      ...KASPERSKY_SKUS,
      "windows-11-pro",
      "idm-1p-1y",
      "idm-1p-lifetime",
      OFFICE_PRO_PLUS_2021_SKU,
    ]);
    const variant = getDigitalProductVariant(OFFICE_PRO_PLUS_2021_SKU)!;
    expect(variant).toMatchObject({ family: "office", devices: 1, durationMonths: null });
    expect(variantDurationLabel(variant)).toBe("Perpétuelle");
    expect(variantGroup(variant)?.label).toBe("Office Pro Plus 2021");
    expect(familyOfSku(OFFICE_PRO_PLUS_2021_SKU)).toMatchObject({
      name: "Office Pro Plus 2021",
      basePath: "/produits-digitaux/office",
    });
    for (const family of ["kaspersky", "windows", "idm"] as const) {
      expect(isFamilySku(DIGITAL_PRODUCT_FAMILIES[family], OFFICE_PRO_PLUS_2021_SKU)).toBe(false);
    }
  });

  it("uses 25-character keys and refuses Microsoft's public keys", () => {
    expect(codeFormatForSku(OFFICE_PRO_PLUS_2021_SKU)).toBe(OFFICE_CODE_FORMAT);
    expect(formatLicenceCode(KEY_A, OFFICE_CODE_FORMAT)).toBe("BCDFG-HJKMP-QRTVW-XY234-6789B");
    expect(isValidLicenceCode(KEY_A.slice(0, 20), OFFICE_CODE_FORMAT)).toBe(false);
    const parsed = parseLicenceCodeInput(
      ["Clé produit", KEY_A.toLowerCase(), "FXYTK-NJJ8C-GB6DW-3DYQT-6F7TH", "VK7JG-NPHTM-C97JM-9MPGT-3V66T", KEY_B, KEY_A].join("\n"),
      OFFICE_CODE_FORMAT,
    );
    expect(parsed.valid.map((line) => line.code)).toEqual([KEY_A, KEY_B]);
    expect(parsed.invalidLines).toEqual([3, 4]);
    expect(parsed.duplicateLines).toEqual([6]);
    // The Windows format is unchanged.
    expect(WINDOWS_CODE_FORMAT.rejected).toHaveLength(2);
  });

  it("is accepted by the manual form, the licence and stock APIs and the PrestaShop endpoint", () => {
    const sku = OFFICE_PRO_PLUS_2021_SKU;
    expect(parseLicenceRequest({ sku, quantity: 1 }).sku).toBe(sku);
    expect(licenceApiPayloadSchema.safeParse({ schemaVersion: 1, sku, quantity: 1 }).success).toBe(true);
    expect(licenceStockPayloadSchema.safeParse({ schemaVersion: 1, skus: [...DIGITAL_PRODUCT_SKUS] }).success).toBe(true);
    expect(
      digitalOrderPayloadSchema.safeParse({
        schemaVersion: 1,
        invoice: buildPayload(),
        licences: [{ lineId: 1, sku, quantity: 1 }],
      }).success,
    ).toBe(true);
    expect(licenceApiPayloadSchema.safeParse({ schemaVersion: 1, sku: "office-pro-plus-2024", quantity: 1 }).success).toBe(false);
  });

  it("names the PDF after the product and the order", () => {
    const name = (orderReference: string | null) =>
      licencePdfFilename({ number: "LIC-1", productSku: OFFICE_PRO_PLUS_2021_SKU, orderReference });
    expect(name("018348")).toBe("OFF21C018348.pdf");
    expect(name(null)).toBe("OFF21CLIC-1.pdf");
    expect(name("../../a\r\nb")).toBe("OFF21C....ab.pdf");
  });
});

describe("Office Pro Plus 2021 licence document", () => {
  const variant = getOfficeVariant(OFFICE_PRO_PLUS_2021_SKU)!;

  it("prints one key page per key, then the installation page, without order information", () => {
    const html = buildOfficeLicenceHtml({
      variant,
      codes: [KEY_A, KEY_B],
      activationRegion: "Maghreb",
      useBefore: "2026-12-01",
      seller: DEFAULT_SELLER_BRANDING,
    });
    expect(html).toContain("BCDFG-HJKMP-QRTVW-XY234-6789B");
    expect(html).toContain("HJKMP-QRTVW-XY234-6789B-CDFGH");
    expect((html.match(/class="print-key"/g) ?? []).length).toBe(2);
    expect((html.match(/<section class="sheet/g) ?? []).length).toBe(3);
    expect(html).toContain("<dt>Clé</dt><dd>1 / 2</dd>");
    expect(html).toContain("<dt>Zone d’activation</dt><dd>Maghreb</dd>");
    expect(html).toContain("<dt>À activer avant le</dt><dd>1er décembre 2026</dd>");
    expect(html).toContain("Page 3 / 3");
    expect(html).toContain("72 heures");
    expect(html).toContain("media/fr-FR/ProPlus2021Retail.img");
    expect(html).toContain("support@techno-smart.tn");
    expect(html).not.toMatch(/N° de licence|Commande :|Client :|LIC-|XXXXX/);
    // Static document: no script, no form field, no external resource.
    expect(html).not.toMatch(/<script|<input|<button|<link /i);
    expect(html).not.toMatch(/src="https?:/i);
  });

  it("omits the optional rows of a plain order", () => {
    const html = buildOfficeLicenceHtml({ variant, codes: [KEY_A], seller: DEFAULT_SELLER_BRANDING });
    expect(html).not.toMatch(/<dt>(Clé|Zone d’activation|À activer avant le)<\/dt>|class="sheet compact"/);
    expect(() => buildOfficeLicenceHtml({ variant, codes: [], seller: DEFAULT_SELLER_BRANDING })).toThrow();
  });

  it("escapes every dynamic value and brands other sellers by name", () => {
    const html = buildOfficeLicenceHtml({
      variant,
      codes: [KEY_A],
      activationRegion: '<script>alert(1)</script>"><img src=x onerror=alert(1)>',
      seller: { name: "Acme & Co", email: 'a"><script>@acme.test', phone: null, website: null },
    });
    expect(html).not.toMatch(/<script|<img src=x/);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain('<span class="brand-text">Acme &amp; Co</span>');
    expect(html).not.toContain("techno-smart");
    expect(html).not.toContain("Techno Smart");
  });

  it("is selected by the shared renderer for Office only", () => {
    const seller = DEFAULT_SELLER_BRANDING;
    const office = buildLicenceDocumentHtml({ codes: [KEY_A], seller, variant });
    expect(office).toContain("Professionnel <b>Plus 2021</b>");
    for (const sku of DIGITAL_PRODUCT_SKUS.filter((item) => item !== OFFICE_PRO_PLUS_2021_SKU)) {
      const html = buildLicenceDocumentHtml({ codes: [KEY_A], seller, variant: getDigitalProductVariant(sku)! });
      expect(html, sku).not.toContain("Plus 2021");
    }
  });
});
