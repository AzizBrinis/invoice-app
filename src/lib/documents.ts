import { roundDecimalProduct } from "@/lib/document-precision";
import { fromCents, toCents } from "@/lib/money";
import {
  allocateProportionalAmounts,
  DEFAULT_TAX_CONFIGURATION,
  roundAmount,
  TaxConfiguration,
  RoundingMode,
} from "@/lib/taxes";

export type LineComputationInput = {
  quantity: number;
  unitPriceHTCents: number;
  unitPriceTTCCents?: number;
  vatRate: number;
  discountRate?: number | null;
  discountAmountCents?: number | null;
};

export type LineComputationResult = {
  quantity: number;
  unitPriceHTCents: number;
  unitPriceTTCCents?: number;
  baseHTCents?: number;
  baseTTCCents?: number;
  vatRate: number;
  discountRate?: number | null;
  discountAmountCents: number;
  totalHTCents: number;
  totalTVACents: number;
  totalTTCCents: number;
  fodecRate?: number | null;
  fodecAmountCents: number;
};

export type VatEntry = {
  rate: number;
  baseHTCents: number;
  totalTVACents: number;
};

export type TaxSummaryEntry = {
  type: "TVA" | "FODEC" | "TIMBRE";
  rate?: number | null;
  label: string;
  baseCents: number;
  amountCents: number;
};

export type DocumentTotals = {
  subtotalHTCents: number;
  totalDiscountCents: number;
  totalTVACents: number;
  totalTTCCents: number;
  vatEntries: VatEntry[];
  globalDiscountAppliedCents: number;
  fodecAmountCents: number;
  timbreAmountCents: number;
  taxSummary: TaxSummaryEntry[];
};

export type LineCalculationOptions = {
  fodecRate?: number | null;
  fodecCalculationOrder?: "BEFORE_TVA" | "AFTER_TVA";
  roundingMode?: RoundingMode;
};

export type DocumentTaxOptions = {
  taxConfiguration?: TaxConfiguration;
  applyFodec?: boolean;
  applyTimbre?: boolean;
  documentFodecRate?: number | null;
  timbreAmountCents?: number | null;
  // Final price (TTC) the user asked for with a global discount. A discount in
  // whole millimes cannot reach every total once VAT is rounded, so the VAT is
  // nudged by at most one millime per line to land on it exactly.
  targetTotalTTCCents?: number | null;
};

export function calculateLineTotals(
  input: LineComputationInput,
  options?: LineCalculationOptions,
): LineComputationResult {
  const roundingMode = options?.roundingMode ?? "nearest-cent";
  const baseTTCCents = input.unitPriceTTCCents == null
    ? undefined : roundDecimalProduct(input.quantity, input.unitPriceTTCCents);
  const baseAmount = baseTTCCents == null
    ? roundDecimalProduct(input.quantity, input.unitPriceHTCents)
    : roundAmount(baseTTCCents * 100 / (100 + input.vatRate), roundingMode);
  const normalizedDiscountRate =
    input.discountRate != null ? Math.max(input.discountRate, 0) : null;
  const computedDiscount =
    input.discountAmountCents ??
    (normalizedDiscountRate
      ? roundDecimalProduct(baseAmount, normalizedDiscountRate, 0.01)
      : 0);
  const discountAmountCents = Math.min(
    Math.max(Math.round(computedDiscount), 0),
    baseAmount,
  );
  const totalHTCents = baseAmount - discountAmountCents;

  const effectiveFodecRate = options?.fodecRate ?? null;
  const fodecAmountCents = effectiveFodecRate
    ? roundAmount(totalHTCents * (effectiveFodecRate / 100), roundingMode)
    : 0;

  const vatBaseCents =
    options?.fodecCalculationOrder === "BEFORE_TVA"
      ? totalHTCents + fodecAmountCents
      : totalHTCents;

  const totalTVACents = baseTTCCents == null
    ? roundAmount(vatBaseCents * (input.vatRate / 100), roundingMode)
    : calculateInclusiveVat(baseTTCCents, baseAmount, totalHTCents, vatBaseCents - totalHTCents, input.vatRate, roundingMode);
  const totalTTCCents = totalHTCents + fodecAmountCents + totalTVACents;

  return {
    quantity: input.quantity,
    unitPriceHTCents: input.unitPriceHTCents,
    ...(baseTTCCents == null ? {} : {
      unitPriceTTCCents: input.unitPriceTTCCents, baseHTCents: baseAmount, baseTTCCents,
    }),
    vatRate: input.vatRate,
    discountRate: normalizedDiscountRate,
    discountAmountCents,
    totalHTCents,
    totalTVACents,
    totalTTCCents,
    fodecRate: effectiveFodecRate,
    fodecAmountCents,
  };
}

// TTC is the agreed VAT-inclusive price before discounts, FODEC and timbre.
// Discounts remain HT amounts. Preserve the original VAT rounding remainder
// and apply the existing tax rounding rule to discounts and additional FODEC.
function calculateInclusiveVat(
  gross: number, baseHT: number, netHT: number, additionalBase: number,
  rate: number, rounding: RoundingMode,
) {
  if (baseHT > 0 && netHT === 0) {
    return roundAmount(additionalBase * rate / 100, rounding);
  }
  return Math.max(0, gross - baseHT - roundAmount((baseHT - netHT) * rate / 100, rounding)) +
    roundAmount(additionalBase * rate / 100, rounding);
}

export function calculateDocumentTotals(
  lines: LineComputationResult[],
  globalDiscountRate?: number | null,
  globalDiscountAmountCents?: number | null,
  taxOptions?: DocumentTaxOptions,
): DocumentTotals {
  const taxConfig = taxOptions?.taxConfiguration ?? DEFAULT_TAX_CONFIGURATION;
  const subtotalHTCents = lines.reduce(
    (sum, line) => sum + line.totalHTCents,
    0,
  );

  const perLineDiscountCents = lines.reduce(
    (sum, line) => sum + line.discountAmountCents,
    0,
  );

  let globalDiscountAppliedCents = 0;

  if (subtotalHTCents > 0) {
    const computedGlobalDiscount =
      globalDiscountAmountCents ??
      (globalDiscountRate
        ? roundDecimalProduct(subtotalHTCents, globalDiscountRate, 0.01)
        : 0);

    globalDiscountAppliedCents = Math.min(
      Math.max(0, Math.round(computedGlobalDiscount)),
      subtotalHTCents,
    );
  }

  const lineBases = lines.map((line) => line.totalHTCents);
  const discountShares =
    subtotalHTCents > 0 && globalDiscountAppliedCents > 0
      ? allocateProportionalAmounts(
          globalDiscountAppliedCents,
          lineBases,
          taxConfig.rounding.total,
        )
      : lineBases.map(() => 0);

  const lineNetHT = lines.map(
    (line, index) => line.totalHTCents - discountShares[index],
  );

  const subtotalAfterGlobal = lineNetHT.reduce((sum, value) => sum + value, 0);

  const fodecToggleEnabled =
    taxConfig.fodec.enabled &&
    (taxOptions?.applyFodec ?? taxConfig.fodec.autoApply);

  const applyFodec =
    fodecToggleEnabled &&
    (taxConfig.fodec.application === "line"
      ? lines.some((line) => (line.fodecRate ?? taxConfig.fodec.rate) > 0)
      : (taxOptions?.documentFodecRate ?? taxConfig.fodec.rate) > 0);

  const lineFodecAmounts = new Array<number>(lines.length).fill(0);
  let fodecAmountCents = 0;
  let effectiveFodecRate = taxConfig.fodec.rate;

  if (applyFodec) {
    if (taxConfig.fodec.application === "line") {
      lines.forEach((line, index) => {
        const rate = line.fodecRate ?? taxConfig.fodec.rate;
        if (rate && rate > 0) {
          const amount = roundAmount(
            lineNetHT[index] * (rate / 100),
            taxConfig.rounding.line,
          );
          lineFodecAmounts[index] = amount;
          fodecAmountCents += amount;
          lines[index].fodecAmountCents = amount;
          lines[index].fodecRate = rate;
        } else {
          lines[index].fodecAmountCents = 0;
          lines[index].fodecRate = null;
        }
      });
    } else {
      effectiveFodecRate = taxOptions?.documentFodecRate ?? taxConfig.fodec.rate;
      const rawAmount = subtotalAfterGlobal * (effectiveFodecRate / 100);
      fodecAmountCents = roundAmount(rawAmount, taxConfig.rounding.total);
      const allocations = allocateProportionalAmounts(
        fodecAmountCents,
        lineNetHT,
        taxConfig.rounding.total,
      );
      allocations.forEach((value, index) => {
        lineFodecAmounts[index] = value;
        lines[index].fodecAmountCents = value;
        lines[index].fodecRate = effectiveFodecRate;
      });
    }
  } else {
    lines.forEach((line) => {
      line.fodecAmountCents = 0;
      line.fodecRate = null;
    });
  }

  const vatAggregates = new Map<
    number,
    {
      baseHTCents: number;
      totalTVACents: number;
    }
  >();

  let totalTVACents = 0;

  const vatBases = lines.map((line, index) =>
    lineNetHT[index] +
    (applyFodec && taxConfig.fodec.calculationOrder === "BEFORE_TVA"
      ? lineFodecAmounts[index]
      : 0));
  const vatAmounts = lines.map((line, index) =>
    line.baseTTCCents != null && line.baseHTCents != null
      ? calculateInclusiveVat(line.baseTTCCents, line.baseHTCents, lineNetHT[index],
        vatBases[index] - lineNetHT[index], line.vatRate, taxConfig.rounding.line)
      : roundAmount(vatBases[index] * (line.vatRate / 100), taxConfig.rounding.line));

  const applyTimbre =
    taxConfig.timbre.enabled &&
    (taxOptions?.applyTimbre ?? taxConfig.timbre.autoApply);

  const timbreAmountCents = applyTimbre
    ? Math.max(
        0,
        Math.round(
          taxOptions?.timbreAmountCents ?? taxConfig.timbre.amountCents,
        ),
      )
    : 0;

  const targetTotal = taxOptions?.targetTotalTTCCents;
  if (targetTotal != null && Number.isFinite(targetTotal) && globalDiscountAppliedCents > 0) {
    const reachedTotal = subtotalAfterGlobal + fodecAmountCents + timbreAmountCents +
      vatAmounts.reduce((sum, amount) => sum + amount, 0);
    const gap = Math.round(targetTotal) - reachedTotal;
    const step = Math.sign(gap);
    // Largest taxed lines first; each takes at most one millime, VAT never negative.
    const adjustable = lines
      .map((line, index) => index)
      .filter((index) => lines[index].vatRate > 0 && lineNetHT[index] > 0 &&
        vatAmounts[index] + step >= 0)
      .sort((a, b) => vatBases[b] - vatBases[a]);
    if (gap !== 0 && Math.abs(gap) <= adjustable.length) {
      adjustable.slice(0, Math.abs(gap)).forEach((index) => {
        vatAmounts[index] += step;
      });
    }
  }

  lines.forEach((line, index) => {
    const vatRate = line.vatRate;
    const baseForVat = vatBases[index];
    const vatAmount = vatAmounts[index];

    totalTVACents += vatAmount;

    const aggregate = vatAggregates.get(vatRate) ?? {
      baseHTCents: 0,
      totalTVACents: 0,
    };
    aggregate.baseHTCents += baseForVat;
    aggregate.totalTVACents += vatAmount;
    vatAggregates.set(vatRate, aggregate);

    lines[index].totalTVACents = vatAmount;
    lines[index].totalTTCCents =
      line.totalHTCents + lineFodecAmounts[index] + vatAmount;
  });

  const vatEntries: VatEntry[] = Array.from(vatAggregates.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([rate, data]) => ({
      rate,
      baseHTCents: data.baseHTCents,
      totalTVACents: data.totalTVACents,
    }));

  const totalTTCCents =
    subtotalAfterGlobal + fodecAmountCents + totalTVACents + timbreAmountCents;

  const taxSummary: TaxSummaryEntry[] = [];

  if (applyFodec && fodecAmountCents > 0) {
    taxSummary.push({
      type: "FODEC",
      rate: effectiveFodecRate,
      label: "FODEC",
      baseCents: subtotalAfterGlobal,
      amountCents: fodecAmountCents,
    });
  }

  vatEntries.forEach((entry) => {
    taxSummary.push({
      type: "TVA",
      rate: entry.rate,
      label: `TVA ${entry.rate}%`,
      baseCents: entry.baseHTCents,
      amountCents: entry.totalTVACents,
    });
  });

  if (timbreAmountCents > 0) {
    taxSummary.push({
      type: "TIMBRE",
      label: "Timbre fiscal",
      baseCents: 0,
      amountCents: timbreAmountCents,
    });
  }

  const orderIndex = new Map<TaxSummaryEntry["type"], number>();
  taxConfig.order.forEach((item, index) => {
    orderIndex.set(item, index);
  });

  taxSummary.sort((a, b) => {
    const orderA = orderIndex.get(a.type) ?? 0;
    const orderB = orderIndex.get(b.type) ?? 0;
    if (orderA !== orderB) {
      return orderA - orderB;
    }
    if (a.type === "TVA" && b.type === "TVA") {
      return (a.rate ?? 0) - (b.rate ?? 0);
    }
    return a.label.localeCompare(b.label);
  });

  return {
    subtotalHTCents,
    totalDiscountCents: perLineDiscountCents + globalDiscountAppliedCents,
    totalTVACents,
    totalTTCCents,
    vatEntries,
    globalDiscountAppliedCents,
    fodecAmountCents,
    timbreAmountCents,
    taxSummary,
  };
}

export function computeDueStatus(
  dueDate: Date | null | undefined,
  status: string,
  amountDueCents: number,
): "a-temps" | "retard" | "paye" | "partiel" | "brouillon" {
  if (status === "BROUILLON") return "brouillon";
  if (amountDueCents <= 0) return "paye";
  if (!dueDate) return "a-temps";
  return dueDate.getTime() < Date.now() ? "retard" : "a-temps";
}

export function centsToCurrencyUnit(
  value: number,
  currencyCode?: string,
): number {
  return fromCents(value, currencyCode);
}

export function currencyUnitToCents(
  value: number,
  currencyCode?: string,
): number {
  return toCents(value, currencyCode);
}

// Deprecated aliases maintained for backwards compatibility
export const centsToEuro = centsToCurrencyUnit;
export const euroToCents = currencyUnitToCents;

export type TargetTotalDiscountStatus =
  | "exact"
  | "approximate"
  | "above_undiscounted_total"
  | "below_minimum_total";

export type TargetTotalDiscountResult = {
  discountCents: number;
  achievedTotalCents: number;
  status: TargetTotalDiscountStatus;
};

/**
 * Finds the global discount (HT, in minor units) that brings the document's
 * total TTC as close as possible to `targetTotalCents`.
 *
 * `totalForDiscount` must return the total TTC for a given global discount;
 * it is non-increasing in the discount, so a binary search finds the answer.
 * Taxes and rounding can make some totals unreachable: the closest total is
 * picked then (ties go to the lower total, so the client never pays more).
 */
export function findGlobalDiscountForTargetTotal(
  targetTotalCents: number,
  maxDiscountCents: number,
  totalForDiscount: (discountCents: number) => number,
): TargetTotalDiscountResult {
  const target = Math.round(targetTotalCents);
  const max = Math.max(0, Math.floor(maxDiscountCents));

  const undiscountedTotal = totalForDiscount(0);
  if (target >= undiscountedTotal) {
    return {
      discountCents: 0,
      achievedTotalCents: undiscountedTotal,
      status: target === undiscountedTotal ? "exact" : "above_undiscounted_total",
    };
  }

  const fullyDiscountedTotal = totalForDiscount(max);
  if (target <= fullyDiscountedTotal) {
    return {
      discountCents: max,
      achievedTotalCents: fullyDiscountedTotal,
      status: target === fullyDiscountedTotal ? "exact" : "below_minimum_total",
    };
  }

  // Invariant: total(low) > target >= total(high).
  let low = 0;
  let high = max;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (totalForDiscount(middle) <= target) {
      high = middle;
    } else {
      low = middle;
    }
  }

  const highTotal = totalForDiscount(high);
  if (highTotal === target) {
    return { discountCents: high, achievedTotalCents: highTotal, status: "exact" };
  }
  const lowTotal = totalForDiscount(low);
  return lowTotal - target < target - highTotal
    ? { discountCents: low, achievedTotalCents: lowTotal, status: "approximate" }
    : { discountCents: high, achievedTotalCents: highTotal, status: "approximate" };
}
