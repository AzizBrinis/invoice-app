import { describe, it, expect } from "vitest";
import {
  calculateDocumentTotals,
  calculateLineTotals,
  findGlobalDiscountForTargetTotal,
} from "@/lib/documents";
import { DEFAULT_TAX_CONFIGURATION, normalizeTaxConfiguration } from "@/lib/taxes";

function solver(options: { timbreCents?: number; withFodec?: boolean } = {}) {
  const taxConfiguration = normalizeTaxConfiguration({
    ...DEFAULT_TAX_CONFIGURATION,
    fodec: { ...DEFAULT_TAX_CONFIGURATION.fodec, enabled: !!options.withFodec, application: "document", rate: 1 },
    timbre: { ...DEFAULT_TAX_CONFIGURATION.timbre, enabled: options.timbreCents != null, amountCents: options.timbreCents ?? 0 },
  });
  const lines = [
    calculateLineTotals({ quantity: 2, unitPriceHTCents: 123_457, vatRate: 19 }),
    calculateLineTotals({ quantity: 1, unitPriceHTCents: 45_000, vatRate: 7 }),
  ];
  const subtotal = lines.reduce((sum, line) => sum + line.totalHTCents, 0);
  const totalFor = (discountCents: number) =>
    calculateDocumentTotals(lines, undefined, discountCents, {
      taxConfiguration,
      applyFodec: !!options.withFodec,
      applyTimbre: options.timbreCents != null,
      timbreAmountCents: options.timbreCents,
    }).totalTTCCents;
  return { subtotal, totalFor };
}

describe("findGlobalDiscountForTargetTotal", () => {
  it("finds a discount that gives the requested total TTC (mixed VAT, FODEC, timbre)", () => {
    const { subtotal, totalFor } = solver({ timbreCents: 1_000, withFodec: true });
    const target = totalFor(0) - 37_777;
    const result = findGlobalDiscountForTargetTotal(target, subtotal, totalFor);
    expect(Math.abs(result.achievedTotalCents - target)).toBeLessThanOrEqual(1);
    expect(totalFor(result.discountCents)).toBe(result.achievedTotalCents);
    expect(result.discountCents).toBeGreaterThan(0);
  });

  it("returns an exact match when one exists", () => {
    const { subtotal, totalFor } = solver();
    const target = totalFor(12_345);
    const result = findGlobalDiscountForTargetTotal(target, subtotal, totalFor);
    expect(result.status).toBe("exact");
    expect(result.achievedTotalCents).toBe(target);
  });

  it("gives no discount when the target is above the undiscounted total", () => {
    const { subtotal, totalFor } = solver();
    const result = findGlobalDiscountForTargetTotal(totalFor(0) + 500, subtotal, totalFor);
    expect(result).toMatchObject({ discountCents: 0, status: "above_undiscounted_total" });
  });

  it("caps the discount at the subtotal when the target is below the minimum total", () => {
    const { subtotal, totalFor } = solver({ timbreCents: 1_000 });
    const result = findGlobalDiscountForTargetTotal(500, subtotal, totalFor);
    expect(result).toMatchObject({ discountCents: subtotal, achievedTotalCents: 1_000, status: "below_minimum_total" });
  });

  it("lets VAT absorb the last millime so an unreachable total is hit exactly", () => {
    // 100 HT at 19 %: no whole-millime discount gives 100.001 TTC (x + round(0.19x) skips it).
    const lines = () => [calculateLineTotals({ quantity: 1, unitPriceHTCents: 100_000, vatRate: 19 })];
    const totalFor = (discountCents: number) =>
      calculateDocumentTotals(lines(), undefined, discountCents).totalTTCCents;
    const solved = findGlobalDiscountForTargetTotal(100_001, 100_000, totalFor);
    expect(solved.status).toBe("approximate");

    const adjusted = calculateDocumentTotals(lines(), undefined, solved.discountCents, {
      targetTotalTTCCents: 100_001,
    });
    expect(adjusted.totalTTCCents).toBe(100_001);
    const netHT = 100_000 - solved.discountCents;
    expect(Math.abs(adjusted.totalTVACents - netHT * 0.19)).toBeLessThan(1);
  });

  it("never moves VAT by more than one millime per line", () => {
    const lines = [calculateLineTotals({ quantity: 1, unitPriceHTCents: 100_000, vatRate: 19 })];
    const plain = calculateDocumentTotals(lines, undefined, 10_000);
    const far = calculateDocumentTotals(lines, undefined, 10_000, { targetTotalTTCCents: plain.totalTTCCents - 5 });
    expect(far.totalTTCCents).toBe(plain.totalTTCCents);
    const noDiscount = calculateDocumentTotals(lines, undefined, undefined, { targetTotalTTCCents: 119_001 });
    expect(noDiscount.totalTTCCents).toBe(119_000);
  });
});
