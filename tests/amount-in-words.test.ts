import { describe, expect, it } from "vitest";
import { amountInWordsFromCents, numberInWords } from "@/lib/amount-in-words";
import { buildDocumentHtml } from "@/server/pdf";

describe("numberInWords", () => {
  it.each([
    [0, "zéro"],
    [21, "vingt et un"],
    [71, "soixante et onze"],
    [80, "quatre-vingts"],
    [81, "quatre-vingt-un"],
    [91, "quatre-vingt-onze"],
    [200, "deux cents"],
    [201, "deux cent un"],
    [1000, "mille"],
    [80000, "quatre-vingt mille"],
    [200000, "deux cent mille"],
    [2000000, "deux millions"],
  ])("%i", (n, words) => {
    expect(numberInWords(n)).toBe(words);
  });
});

describe("amountInWordsFromCents", () => {
  it("TND with millimes", () => {
    expect(amountInWordsFromCents(1250500, "TND")).toBe("mille deux cent cinquante dinars et cinq cents millimes");
  });
  it("singulars", () => {
    expect(amountInWordsFromCents(1001, "TND")).toBe("un dinar et un millime");
  });
  it("millions take 'de'", () => {
    expect(amountInWordsFromCents(1_000_000_000, "TND")).toBe("un million de dinars");
  });
  it("EUR cents", () => {
    expect(amountInWordsFromCents(1235, "EUR")).toBe("douze euros et trente-cinq centimes");
  });
});

describe("document PDF total in words", () => {
  const doc = (status: string) =>
    ({
      id: "d1", number: "N-1", status, issueDate: new Date("2026-12-01"), dueDate: null, validUntil: null,
      currency: "TND", globalDiscountRate: null, subtotalHTCents: 0, totalDiscountCents: 0, totalTVACents: 0,
      totalTTCCents: 700000, notes: null, client: { displayName: "Client" }, lines: [], payments: [],
    }) as unknown as Parameters<typeof buildDocumentHtml>[1];
  const settings = { companyName: "Techno Smart", defaultCurrency: "TND" } as Parameters<typeof buildDocumentHtml>[2];

  it("invoice", () => {
    expect(buildDocumentHtml("invoice", doc("PAYEE"), settings)).toContain(
      'Arrêtée la présente facture à la somme de : <span class="font-bold" style="color:#000">Sept cents dinars</span>.',
    );
  });
  it("quote", () => {
    expect(buildDocumentHtml("quote", doc("ENVOYE"), settings)).toContain(
      "Arrêté le présent devis à la somme de : <span class=\"font-bold\" style=\"color:#000\">Sept cents dinars</span>.",
    );
  });
});
