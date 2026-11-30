import { describe, expect, it } from "vitest";
import { ALL_DIGITAL_PRODUCT_VARIANTS, codeFormatForSku } from "@/lib/digital-products/catalog";
import { licenceCodeHint } from "@/lib/digital-products/licence-code-format";
import { fingerprintLicenceCode } from "@/server/digital-products/licence-crypto";
import { DEFAULT_SELLER_BRANDING } from "@/server/digital-products/kaspersky-licence-html";
import { buildLicenceDocumentHtml } from "@/server/digital-products/licences";
import {
  LicenceCodeIntegrityError,
  licenceSealOf,
  preSendFailures,
  verifyLicenceCodes,
  verifyLicenceHtml,
  type PreSendInput,
} from "@/server/digital-products/pre-send-check";
import { prestashopOrderPayloadSchema } from "@/server/integrations/prestashop/payload";
import { buildPayload } from "./fixtures/prestashop-order";

const TENANT = "tenant-1";

/** Deterministic, well-formed test codes of `length` characters. */
function codesFor(length: number, count: number, seed = 0) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from({ length: count }, (_, n) =>
    Array.from({ length }, (_, i) => alphabet[(i * 7 + n * 13 + seed * 5 + 3) % alphabet.length]).join(""),
  );
}

function rowsFor(codes: string[]) {
  return codes.map((code) => ({ codeHint: licenceCodeHint(code), codeFingerprint: fingerprintLicenceCode(TENANT, code) }));
}

function caught(run: () => unknown) {
  try {
    run();
  } catch (error) {
    return error instanceof LicenceCodeIntegrityError ? error.check : `other:${String(error)}`;
  }
  return null;
}

describe("licence code verification (render time)", () => {
  const sku = "kaspersky-plus-3p-1y";
  const codes = codesFor(20, 3);
  const verify = (overrides: Partial<Parameters<typeof verifyLicenceCodes>[0]> = {}) =>
    verifyLicenceCodes({ tenantId: TENANT, licenceOrderId: "dlord-1", sku, quantity: 3, rows: rowsFor(codes), codes, ...overrides });

  it("accepts the imported codes and seals them by fingerprint only", () => {
    const seal = verify();
    expect(seal).toBe(licenceSealOf("dlord-1", rowsFor(codes).map((row) => row.codeFingerprint)));
    expect(seal).toMatch(/^[0-9a-f]{64}$/);
    for (const code of codes) expect(seal).not.toContain(code.toLowerCase());
    // Order of the rows does not matter, the licence order does.
    expect(licenceSealOf("dlord-1", [...rowsFor(codes)].reverse().map((row) => row.codeFingerprint))).toBe(seal);
    expect(licenceSealOf("dlord-2", rowsFor(codes).map((row) => row.codeFingerprint))).not.toBe(seal);
  });

  it("refuses a code that differs from the imported one by a single character", () => {
    const typo = [...codes];
    typo[1] = `${typo[1].slice(0, 7)}${typo[1][7] === "A" ? "B" : "A"}${typo[1].slice(8)}`;
    expect(caught(() => verify({ codes: typo }))).toBe("CODE_FINGERPRINT");
  });

  it("refuses malformed, swapped, duplicated or missing codes", () => {
    expect(caught(() => verify({ codes: [codes[0], codes[1], codes[2].slice(0, 19)] }))).toBe("CODE_FORMAT");
    expect(caught(() => verify({ codes: [codes[0], codes[1], `${codes[2].slice(0, 5)}-${codes[2].slice(5)}`] }))).toBe("CODE_FORMAT");
    expect(caught(() => verify({ codes: [codes[1], codes[0], codes[2]] }))).toBe("CODE_FINGERPRINT");
    expect(caught(() => verify({ codes: [codes[0], codes[1]], quantity: 3 }))).toBe("CODE_COUNT");
    expect(caught(() => verify({ codes: [codes[0], codes[0], codes[2]], rows: rowsFor([codes[0], codes[0], codes[2]]) }))).toBe("CODE_DUPLICATE");
    const rows = rowsFor(codes);
    expect(caught(() => verify({ rows: [rows[0], { ...rows[1], codeFingerprint: null }, rows[2]] }))).toBe("CODE_FINGERPRINT_MISSING");
    expect(caught(() => verify({ rows: [rows[0], { ...rows[1], codeHint: "ZZZZ" }, rows[2]] }))).toBe("CODE_HINT");
    expect(caught(() => verify({ sku: "windows-11-pro" }))).not.toBeNull(); // Windows keys have 25 characters
  });

  it("fails with the check name only, never a code", () => {
    try {
      verify({ codes: [codes[1], codes[0], codes[2]] });
    } catch (error) {
      for (const code of codes) expect(String((error as Error).message)).not.toContain(code);
    }
  });
});

describe("licence document content", () => {
  it.each(ALL_DIGITAL_PRODUCT_VARIANTS.map((variant) => [variant.sku, variant] as const))("%s shows exactly its codes", (_sku, variant) => {
    const format = codeFormatForSku(variant.sku);
    const codes = codesFor(format.length, 2);
    const html = buildLicenceDocumentHtml({ variant, codes, seller: DEFAULT_SELLER_BRANDING });
    expect(caught(() => verifyLicenceHtml(html, codes, format))).toBeNull();
    // A code missing from the document, or another code printed in it, is refused.
    expect(caught(() => verifyLicenceHtml(html, [...codes, codesFor(format.length, 1, 1)[0]], format))).toBe("DOCUMENT_CODE_MISSING");
    expect(caught(() => verifyLicenceHtml(html, [codes[0]], format))).toBe("DOCUMENT_UNEXPECTED_CODE");
  });
});

describe("final check before the e-mail", () => {
  const order = prestashopOrderPayloadSchema.parse(buildPayload());
  const pdf = (label: string) => new Uint8Array(Buffer.from(`%PDF-1.7 ${label}`));
  const licence = (id: string, lineId: string, sku: string, quantity: number) => ({
    lineId,
    order: {
      id, number: `LIC-${id}`, productSku: sku, quantity, status: "GENERATED" as const,
      customerEmail: order.customer.email.toLowerCase(), externalOrderId: String(order.order.id), externalLineId: lineId,
    },
  });
  const base = (): PreSendInput => ({
    order,
    requestedLicences: [
      { lineId: "9876", sku: "kaspersky-plus-3p-1y", quantity: 1 },
      { lineId: "9877", sku: "kaspersky-standard-1p-1y", quantity: 2 },
    ],
    recipient: order.customer.email,
    invoice: {
      id: "inv-42", number: "FAC-2026-00042", status: "PAYEE", reference: order.order.reference, issueDate: new Date(),
      currency: "TND", totalTTCCents: 245_000, amountPaidCents: 245_000,
    },
    expectedInvoiceFilename: "FAC-2026-00042.pdf",
    totals: { totalTolerance: "0.010", applyTimbre: false },
    licenceOrders: [licence("dlord-1", "9876", "kaspersky-plus-3p-1y", 1), licence("dlord-2", "9877", "kaspersky-standard-1p-1y", 2)],
    invoiceAttachment: { filename: "FAC-2026-00042.pdf", content: pdf("invoice") },
    licenceAttachments: [
      { filename: "KSPLC.pdf", content: pdf("l1"), licenceOrderId: "dlord-1", seal: "a".repeat(64) },
      { filename: "KSSDC.pdf", content: pdf("l2"), licenceOrderId: "dlord-2", seal: "b".repeat(64) },
    ],
    expectedLicenceOrderIds: ["dlord-1", "dlord-2"],
    storedSeals: new Map([["dlord-1", "a".repeat(64)], ["dlord-2", "b".repeat(64)]]),
  });

  it("passes for a consistent order", () => {
    expect(preSendFailures(base())).toEqual([]);
  });

  it.each([
    ["EMAIL_RECIPIENT", (input: PreSendInput) => ({ ...input, recipient: "attacker@example.com" })],
    ["EMAIL_RECIPIENT", (input: PreSendInput) => ({ ...input, recipient: "not an e-mail" })],
    ["LICENCE_CUSTOMER", (input: PreSendInput) => ({ ...input, licenceOrders: [{ ...input.licenceOrders[0], order: { ...input.licenceOrders[0].order, customerEmail: "other@example.com" } }, input.licenceOrders[1]] })],
    ["INVOICE_REFERENCE", (input: PreSendInput) => ({ ...input, invoice: { ...input.invoice, reference: "OTHERREF" } })],
    ["INVOICE_CURRENCY", (input: PreSendInput) => ({ ...input, invoice: { ...input.invoice, currency: "EUR" } })],
    ["INVOICE_TOTAL", (input: PreSendInput) => ({ ...input, invoice: { ...input.invoice, totalTTCCents: 254_000 } })],
    ["INVOICE_STATUS", (input: PreSendInput) => ({ ...input, invoice: { ...input.invoice, status: "ANNULEE" } })],
    ["LICENCE_PRODUCT", (input: PreSendInput) => ({ ...input, licenceOrders: [{ ...input.licenceOrders[0], order: { ...input.licenceOrders[0].order, productSku: "kaspersky-premium-5p-1y" } }, input.licenceOrders[1]] })],
    ["LICENCE_QUANTITY", (input: PreSendInput) => ({ ...input, licenceOrders: [input.licenceOrders[0], { ...input.licenceOrders[1], order: { ...input.licenceOrders[1].order, quantity: 3 } }] })],
    ["LICENCE_LINES", (input: PreSendInput) => ({ ...input, licenceOrders: [input.licenceOrders[0]] })],
    ["LICENCE_LINES", (input: PreSendInput) => ({ ...input, licenceOrders: [input.licenceOrders[0], { ...input.licenceOrders[1], order: { ...input.licenceOrders[1].order, externalOrderId: "999" } }] })],
    ["LICENCE_STATUS", (input: PreSendInput) => ({ ...input, licenceOrders: [input.licenceOrders[0], { ...input.licenceOrders[1], order: { ...input.licenceOrders[1].order, status: "CANCELLED" as const } }] })],
    ["ATTACHMENT_INVOICE", (input: PreSendInput) => ({ ...input, invoiceAttachment: { filename: "FAC-2026-00041.pdf", content: pdf("x") } })],
    ["ATTACHMENT_INVOICE", (input: PreSendInput) => ({ ...input, invoiceAttachment: { filename: "FAC-2026-00042.pdf", content: new Uint8Array(Buffer.from("<html>not a pdf</html>")) } })],
    ["ATTACHMENT_LICENCES", (input: PreSendInput) => ({ ...input, licenceAttachments: [input.licenceAttachments[0]] })],
    ["ATTACHMENT_LICENCES", (input: PreSendInput) => ({ ...input, licenceAttachments: [...input.licenceAttachments, input.licenceAttachments[0]] })],
    ["LICENCE_SEAL", (input: PreSendInput) => ({ ...input, storedSeals: new Map([["dlord-1", "a".repeat(64)], ["dlord-2", "c".repeat(64)]]) })],
  ] as const)("%s", (check, change) => {
    expect(preSendFailures(change(base()))).toContain(check);
  });

  it("follows the administrator's choice of attachments", () => {
    const input = base();
    expect(preSendFailures({ ...input, invoiceAttachment: null, licenceAttachments: [input.licenceAttachments[1]], expectedLicenceOrderIds: ["dlord-2"] })).toEqual([]);
    expect(preSendFailures({ ...input, expectedLicenceOrderIds: ["dlord-2"] })).toContain("ATTACHMENT_LICENCES");
  });
});
