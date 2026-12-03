/** @vitest-environment jsdom */
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuoteEditor } from "@/app/(app)/devis/quote-editor";
import { InvoiceEditor } from "@/app/(app)/factures/invoice-editor";
import { DEFAULT_TAX_CONFIGURATION } from "@/lib/taxes";
import { SUPPORTED_CURRENCIES } from "@/lib/currency";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/ui/toast-provider", () => ({ useToast: () => ({ addToast: vi.fn() }) }));
vi.mock("@/app/(app)/factures/actions", () => ({ submitInvoiceFormAction: vi.fn() }));

const taxConfiguration = {
  ...DEFAULT_TAX_CONFIGURATION,
  timbre: { ...DEFAULT_TAX_CONFIGURATION.timbre, enabled: false, autoApply: false },
  fodec: { ...DEFAULT_TAX_CONFIGURATION.fodec, enabled: false, autoApply: false },
};
const defaults = {
  submitLabel: "Enregistrer", defaultCurrency: "TND" as const,
  clients: [{ id: "client", displayName: "Client" }],
  currencyOptions: SUPPORTED_CURRENCIES, taxConfiguration,
};

describe("final price (TTC) → global discount", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => { container = document.createElement("div"); document.body.append(container); root = createRoot(container); });
  afterEach(async () => { await act(() => root.unmount()); container.remove(); });
  async function change(element: HTMLInputElement | HTMLSelectElement, value: string) {
    await act(() => {
      const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
      element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    });
  }
  const input = (id: string) => container.querySelector<HTMLInputElement>(`#${id}`)!;
  async function serializedPayload() {
    const form = container.querySelector("form")!;
    form.addEventListener("submit", (event) => event.preventDefault(), { once: true });
    await act(() => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    return JSON.parse(container.querySelector<HTMLInputElement>('input[name="payload"]')!.value);
  }

  for (const kind of ["quote", "invoice"] as const) {
    it(`${kind}: derives the discount from the final price and saves it as an amount`, async () => {
      await act(() => root.render(kind === "quote" ? createElement(QuoteEditor, { ...defaults, action: vi.fn() })
        : createElement(InvoiceEditor, { ...defaults, products: [], clients: defaults.clients as ComponentProps<typeof InvoiceEditor>["clients"] })));
      const prices = [...container.querySelectorAll<HTMLInputElement>('input[aria-label^="Prix unitaire"]')];
      await change(prices[0], "100.000"); // HT 100, TVA 19 % → TTC 119

      await change(input("globalTargetTotal"), "107.100"); // = 90 HT × 1.19
      expect(input("globalDiscountAmount").value).toBe("10");
      expect(input("globalDiscountRate").value).toBe("");
      expect(container.textContent).toContain("Remise calculée");
      expect(await serializedPayload()).toMatchObject({ globalDiscountRate: null, globalDiscountAmountCents: 10000 });

      // Changing a line keeps the final price: the discount follows.
      await change(prices[0], "200.000");
      expect((await serializedPayload()).globalDiscountAmountCents).toBe(110000);

      // Typing a % leaves final-price mode.
      await change(input("globalDiscountRate"), "5");
      expect(input("globalTargetTotal").value).toBe("");
      expect(await serializedPayload()).toMatchObject({ globalDiscountRate: 5, globalDiscountAmountCents: null });

      // 100.001 cannot be reached by the discount alone: VAT takes the last millime.
      await change(prices[0], "100.000");
      await change(input("globalTargetTotal"), "100.001");
      expect(container.textContent).toContain("TVA arrondie au millime près");
      expect(container.textContent).not.toContain("Total exact impossible");
      expect((await serializedPayload()).taxes).toMatchObject({ targetTotalTTCCents: 100001 });

      await change(input("globalTargetTotal"), "999");
      expect(container.textContent).toContain("dépasse le total sans remise");
      expect((await serializedPayload()).globalDiscountAmountCents).toBeNull();
    });
  }
});
