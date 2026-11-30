import { describe, expect, it } from "vitest";
import { loadDeliveryPolicy } from "@/server/digital-products/delivery-policy";
import { paymentKindOf } from "@/server/digital-products/payment-method";
import { checkShopOrder, type ShopCallbackDeps } from "@/server/digital-products/shop-callback";

describe("payment method of a shop order", () => {
  it("trusts the module name, falls back to the label", () => {
    expect(paymentKindOf({ paymentModule: "ps_wirepayment", paymentMethod: "ClicToPay" })).toBe("bank_transfer");
    expect(paymentKindOf({ paymentModule: "clictopay", paymentMethod: "Carte bancaire" })).toBe("clictopay");
    expect(paymentKindOf({ paymentModule: "ps_checkpayment", paymentMethod: "Virement bancaire" })).toBe("other");
    expect(paymentKindOf({ paymentMethod: "Virement bancaire" })).toBe("bank_transfer");
    expect(paymentKindOf({ paymentMethod: "Bank transfer" })).toBe("bank_transfer");
    expect(paymentKindOf({ paymentMethod: "Click To Pay" })).toBe("clictopay");
    expect(paymentKindOf({ paymentMethod: "Paiement par carte (ClicToPay)" })).toBe("clictopay");
    expect(paymentKindOf({ paymentMethod: "Paiement à la livraison" })).toBe("other");
  });

  it("holds at least 60 s in production; a typo never removes the hold", () => {
    expect(loadDeliveryPolicy({ NODE_ENV: "production" })).toMatchObject({ paymentHoldSeconds: 60, maxFraudScore: 0, otherPaymentMethods: "review" });
    expect(loadDeliveryPolicy({ NODE_ENV: "production", DIGITAL_ORDER_PAYMENT_HOLD_SECONDS: "0" }).paymentHoldSeconds).toBe(60);
    expect(loadDeliveryPolicy({ NODE_ENV: "production", DIGITAL_ORDER_PAYMENT_HOLD_SECONDS: "120" }).paymentHoldSeconds).toBe(120);
    expect(loadDeliveryPolicy({ DIGITAL_ORDER_PAYMENT_HOLD_SECONDS: "abc" }).paymentHoldSeconds).toBe(60);
    expect(loadDeliveryPolicy({ DIGITAL_ORDER_PAYMENT_HOLD_SECONDS: "0" }).paymentHoldSeconds).toBe(0);
    expect(loadDeliveryPolicy({ DIGITAL_ORDER_MAX_FRAUD_SCORE: "30" }).maxFraudScore).toBe(30);
  });
});

describe("order.check answer with the ClicToPay gateway", () => {
  const SECRET = "ssssssssssssssssssssssssssssssssssssssss";
  const check = (answer: unknown) =>
    checkShopOrder(
      { url: "https://shop.example.com/index.php?fc=module&module=tsinvoiceapp&controller=fulfilmentnotify", keyId: "k1", fulfilmentId: "dlful-1", shopId: 1, orderId: 42, orderReference: "018348" },
      {
        loadConfig: () => ({ ok: true as const, config: { keys: new Map([["k1", Buffer.from(SECRET)]]) } as never }),
        transport: async () => ({ status: 200, text: JSON.stringify(answer) }),
        resolve: async () => [{ address: "93.184.216.34" }],
        wait: async () => {},
        env: { NODE_ENV: "production" },
      } satisfies Partial<ShopCallbackDeps>,
    );
  const base = { ok: true, event: "order.check", orderId: 42, payable: true };

  it("keeps a well-formed gateway confirmation", async () => {
    expect(await check({ ...base, gateway: { provider: "clictopay", paid: true, orderStatus: 2, fraudScore: 12 } })).toEqual({
      ok: true, payable: true, gateway: { provider: "clictopay", paid: true, orderStatus: 2, fraudScore: 12 },
    });
    expect(await check({ ...base, gateway: { provider: "clictopay", paid: true, orderStatus: 2 } })).toMatchObject({
      gateway: { fraudScore: null },
    });
  });

  it("drops anything malformed (never read as a confirmation)", async () => {
    for (const gateway of [null, "paid", { provider: "other", paid: true }, { provider: "clictopay", paid: "yes" }]) {
      expect(await check({ ...base, gateway })).toEqual({ ok: true, payable: true });
    }
    expect(await check({ ...base, gateway: { provider: "clictopay", paid: true, fraudScore: -3 } })).toMatchObject({ gateway: { fraudScore: null } });
  });

  it("reports the gateway refusal reason", async () => {
    expect(await check({ ...base, payable: false, reason: "GATEWAY_NOT_PAID" })).toEqual({ ok: true, payable: false, reason: "GATEWAY_NOT_PAID" });
  });
});
