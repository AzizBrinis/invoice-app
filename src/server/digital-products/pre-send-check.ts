import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { codeFormatForSku } from "@/lib/digital-products/catalog";
import {
  formatLicenceCode,
  isValidLicenceCode,
  licenceCodeHint,
  normalizeLicenceCode,
  type LicenceCodeFormat,
} from "@/lib/digital-products/licence-code-format";
import { fingerprintLicenceCode } from "@/server/digital-products/licence-crypto";
import type { LicenceOrderRecord } from "@/server/digital-products/store";
import { mapPrestashopOrder, type PrestashopOrderPayload } from "@/server/integrations/prestashop/payload";
import type { InvoiceSummary } from "@/server/integrations/prestashop/service";

/**
 * Last checks of a digital order, right before the customer e-mail leaves.
 *
 * 1. At render time ({@link verifyLicenceCodes}, {@link verifyLicenceHtml}):
 *    every decrypted code has its product's format, its keyed fingerprint
 *    (HMAC taken at import) and its stored hint, no code repeats, and the
 *    document shows exactly these codes. The render returns a seal of the
 *    codes it printed: a hash of their fingerprints, never of the codes.
 * 2. Before sending ({@link preSendFailures}): recipient, invoice, licence
 *    lines, attachments, and the seal of each attached licence document
 *    recomputed from the stored fingerprints.
 *
 * Nothing here logs or returns a code, a fingerprint or an e-mail address:
 * failures are check names only.
 */

export class LicenceCodeIntegrityError extends Error {
  constructor(public readonly check: string) {
    super(`Vérification des codes de licence échouée (${check}).`);
    this.name = "LicenceCodeIntegrityError";
  }
}

const SEAL_VERSION = "licence-seal|v1";

/** Seal of the codes of a licence order, from their keyed fingerprints (order-independent). */
export function licenceSealOf(licenceOrderId: string, fingerprints: readonly string[]): string {
  const sorted = [...fingerprints].map((value) => value.toLowerCase()).sort();
  return createHash("sha256").update(`${SEAL_VERSION}|${licenceOrderId}|${sorted.join(",")}`, "utf8").digest("hex");
}

function sameHex(a: string, b: string) {
  const left = Buffer.from(a.toLowerCase(), "utf8");
  const right = Buffer.from(b.toLowerCase(), "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Decrypted codes of a licence order against what was recorded at import.
 * AES-GCM already proves each ciphertext belongs to its row; this proves the
 * clear text is the code that was imported (same HMAC fingerprint and hint),
 * is well-formed for the product and is not printed twice.
 *
 * @returns the seal of the verified codes
 */
export function verifyLicenceCodes(params: {
  tenantId: string;
  licenceOrderId: string;
  sku: string;
  quantity: number;
  rows: readonly { codeHint: string; codeFingerprint: string | null }[];
  codes: readonly string[];
}): string {
  const format = codeFormatForSku(params.sku);
  if (params.codes.length !== params.quantity || params.rows.length !== params.codes.length) {
    throw new LicenceCodeIntegrityError("CODE_COUNT");
  }
  const seen = new Set<string>();
  const fingerprints: string[] = [];
  params.codes.forEach((code, index) => {
    const row = params.rows[index];
    const normalized = normalizeLicenceCode(code);
    if (normalized !== code || !isValidLicenceCode(normalized, format)) throw new LicenceCodeIntegrityError("CODE_FORMAT");
    if (!row.codeFingerprint) throw new LicenceCodeIntegrityError("CODE_FINGERPRINT_MISSING");
    const fingerprint = fingerprintLicenceCode(params.tenantId, normalized);
    if (!sameHex(fingerprint, row.codeFingerprint)) throw new LicenceCodeIntegrityError("CODE_FINGERPRINT");
    if (licenceCodeHint(normalized) !== row.codeHint.toUpperCase()) throw new LicenceCodeIntegrityError("CODE_HINT");
    if (seen.has(normalized)) throw new LicenceCodeIntegrityError("CODE_DUPLICATE");
    seen.add(normalized);
    fingerprints.push(fingerprint);
  });
  return licenceSealOf(params.licenceOrderId, fingerprints);
}

/**
 * The licence document shows each code of the order, exactly as formatted,
 * and no other code-shaped value (another order's code, a truncated one).
 * Microsoft's public non-activating keys (the format's `rejected` list) may
 * appear in the instructions: the Windows guide prints the edition-upgrade key.
 */
export function verifyLicenceHtml(html: string, codes: readonly string[], format: LicenceCodeFormat) {
  const expected = new Set(codes.map((code) => formatLicenceCode(code, format)));
  for (const code of expected) {
    if (!html.includes(code)) throw new LicenceCodeIntegrityError("DOCUMENT_CODE_MISSING");
  }
  const groups = Math.ceil(format.length / format.groupSize);
  const group = `[A-Z0-9]{${format.groupSize}}`;
  const shape = new RegExp(`(?<![A-Za-z0-9-])${group}(?:-${group}){${groups - 1}}(?![A-Za-z0-9-])`, "g");
  for (const match of html.matchAll(shape)) {
    if (expected.has(match[0]) || format.rejected.includes(normalizeLicenceCode(match[0]))) continue;
    throw new LicenceCodeIntegrityError("DOCUMENT_UNEXPECTED_CODE");
  }
}

export type PreSendAttachment = { filename: string; content: Uint8Array };

export type PreSendInput = {
  order: PrestashopOrderPayload;
  requestedLicences: readonly { lineId: string; sku: string; quantity: number }[];
  recipient: string;
  invoice: InvoiceSummary;
  expectedInvoiceFilename: string;
  totals: { totalTolerance: string; applyTimbre: boolean };
  licenceOrders: readonly { lineId: string; order: Pick<LicenceOrderRecord, "id" | "number" | "productSku" | "quantity" | "status" | "customerEmail" | "externalOrderId" | "externalLineId"> }[];
  /** null when the administrator removed the invoice from the e-mail. */
  invoiceAttachment: PreSendAttachment | null;
  /** Licence documents attached, with the seal returned by their render. */
  licenceAttachments: readonly (PreSendAttachment & { licenceOrderId: string; seal: string })[];
  /** Licence orders whose document must be attached (all, or the administrator's choice). */
  expectedLicenceOrderIds: readonly string[];
  /** Seal recomputed from the stored fingerprints, per licence order. */
  storedSeals: ReadonlyMap<string, string>;
};

const emailSchema = z.string().email();

function isPdf(content: Uint8Array) {
  return content.byteLength > 8 && Buffer.from(content.subarray(0, 5)).toString("latin1") === "%PDF-";
}

/** Names of the failed checks; empty when the e-mail may leave. */
export function preSendFailures(input: PreSendInput): string[] {
  const failures = new Set<string>();
  const { order } = input;
  const recipient = input.recipient.trim().toLowerCase();

  // --- Recipient: the customer of the order, a valid address, the one the licences were reserved for.
  if (!emailSchema.safeParse(recipient).success || recipient !== order.customer.email.trim().toLowerCase()) {
    failures.add("EMAIL_RECIPIENT");
  }
  if (input.licenceOrders.some((entry) => (entry.order.customerEmail ?? "").trim().toLowerCase() !== recipient)) {
    failures.add("LICENCE_CUSTOMER");
  }

  // --- Invoice: this order, its currency and total (without the invoice's own timbre), not cancelled.
  const { invoice } = input;
  if (invoice.reference !== order.order.reference) failures.add("INVOICE_REFERENCE");
  if (invoice.currency !== order.order.currency) failures.add("INVOICE_CURRENCY");
  if (invoice.status === "ANNULEE") failures.add("INVOICE_STATUS");
  try {
    const mapped = mapPrestashopOrder(order, { ...input.totals, recordPayments: false });
    const invoiced = invoice.totalTTCCents - (invoice.timbreAmountCents ?? 0);
    if (Math.abs(invoiced - mapped.expectedTotalTTCMinor) > mapped.toleranceMinor) failures.add("INVOICE_TOTAL");
  } catch {
    failures.add("INVOICE_TOTAL");
  }

  // --- Licences: one per requested line, same product and quantity, still valid.
  const byLine = new Map(input.requestedLicences.map((line) => [line.lineId, line]));
  if (input.licenceOrders.length !== byLine.size || new Set(input.licenceOrders.map((entry) => entry.lineId)).size !== byLine.size) {
    failures.add("LICENCE_LINES");
  }
  for (const entry of input.licenceOrders) {
    const line = byLine.get(entry.lineId);
    const licence = entry.order;
    if (!line || licence.externalLineId !== entry.lineId || licence.externalOrderId !== String(order.order.id)) {
      failures.add("LICENCE_LINES");
      continue;
    }
    if (licence.productSku !== line.sku) failures.add("LICENCE_PRODUCT");
    if (licence.quantity !== line.quantity) failures.add("LICENCE_QUANTITY");
    if (licence.status !== "GENERATED" && licence.status !== "DELIVERED") failures.add("LICENCE_STATUS");
  }
  const requested = input.requestedLicences.reduce((sum, line) => sum + line.quantity, 0);
  const allocated = input.licenceOrders.reduce((sum, entry) => sum + entry.order.quantity, 0);
  if (requested !== allocated) failures.add("LICENCE_QUANTITY");

  // --- Attachments: the invoice PDF of this invoice, one document per expected licence, each sealed.
  if (input.invoiceAttachment) {
    if (input.invoiceAttachment.filename !== input.expectedInvoiceFilename || !isPdf(input.invoiceAttachment.content)) {
      failures.add("ATTACHMENT_INVOICE");
    }
  }
  const attached = new Map<string, number>();
  for (const pdf of input.licenceAttachments) attached.set(pdf.licenceOrderId, (attached.get(pdf.licenceOrderId) ?? 0) + 1);
  const known = new Set(input.licenceOrders.map((entry) => entry.order.id));
  for (const id of input.expectedLicenceOrderIds) {
    if (!known.has(id) || attached.get(id) !== 1) failures.add("ATTACHMENT_LICENCES");
  }
  if ([...attached.keys()].some((id) => !input.expectedLicenceOrderIds.includes(id))) failures.add("ATTACHMENT_LICENCES");
  for (const pdf of input.licenceAttachments) {
    if (!isPdf(pdf.content)) failures.add("ATTACHMENT_LICENCES");
    const stored = input.storedSeals.get(pdf.licenceOrderId);
    if (!stored || !sameHex(stored, pdf.seal)) failures.add("LICENCE_SEAL");
  }

  return [...failures];
}
