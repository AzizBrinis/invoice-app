/**
 * Payment method of a PrestaShop order, as far as automatic delivery cares:
 *
 *  - "bank_transfer": an employee marks the order paid by hand once the money
 *    arrives, so a wrong click must be revertible before the codes go out;
 *  - "clictopay": card payment (module "clictopay"); before delivery the shop
 *    also asks the gateway (getOrderStatusExtended.do) that the payment was
 *    captured, for the right amount, with a low fraud score;
 *  - "other": anything else; held for a person unless configured otherwise.
 *
 * The technical module name (`paymentModule`, module >= 1.7.5) decides when it
 * is present; the display name is a fallback for requests built before that.
 */

export type PaymentKind = "bank_transfer" | "clictopay" | "other";

const BANK_TRANSFER_MODULES = new Set(["ps_wirepayment", "bankwire"]);
const CLICTOPAY_MODULES = new Set(["clictopay"]);

function normalize(value: string) {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function paymentKindOf(order: { paymentModule?: string | null; paymentMethod: string }): PaymentKind {
  const moduleName = order.paymentModule?.trim().toLowerCase();
  if (moduleName) {
    if (BANK_TRANSFER_MODULES.has(moduleName)) return "bank_transfer";
    if (CLICTOPAY_MODULES.has(moduleName)) return "clictopay";
    return "other";
  }
  const label = normalize(order.paymentMethod);
  if (/\bcli(c|ck) ?to ?pay\b/.test(label)) return "clictopay";
  if (/\b(virement|wire|bank ?transfer|transfert bancaire)\b/.test(label)) return "bank_transfer";
  return "other";
}
