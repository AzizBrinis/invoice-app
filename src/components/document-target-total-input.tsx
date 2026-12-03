"use client";

import { DocumentDecimalInput } from "@/components/document-decimal-input";
import { parseDocumentAmount } from "@/lib/document-precision";
import {
  findGlobalDiscountForTargetTotal,
  type DocumentTotals,
  type TargetTotalDiscountResult,
} from "@/lib/documents";
import { formatCurrency } from "@/lib/formatters";
import { fromCents } from "@/lib/money";

export type TargetTotalResolution = TargetTotalDiscountResult & {
  targetTotalCents: number;
  // The discount alone missed the total by a rounding step; VAT absorbed it.
  vatAdjusted: boolean;
};

/**
 * Global discount and totals when the user typed the final price (TTC) they
 * want. `totalsFor` computes the document totals for a discount, optionally
 * passing the target so the VAT rounding can absorb the last millime.
 * Returns null when no usable target was typed, so the editor falls back to
 * the % / amount fields.
 */
export function resolveTargetTotalDiscount(
  targetTotal: string,
  currency: string,
  subtotalHTCents: number,
  totalsFor: (discountCents: number, targetTotalTTCCents?: number) => DocumentTotals,
): { result: TargetTotalResolution; totals: DocumentTotals } | null {
  if (targetTotal.trim() === "") return null;
  const targetTotalCents = parseDocumentAmount(targetTotal, currency);
  if (!Number.isFinite(targetTotalCents)) return null;
  const solved = findGlobalDiscountForTargetTotal(
    targetTotalCents,
    subtotalHTCents,
    (discountCents) => totalsFor(discountCents).totalTTCCents,
  );
  const totals = totalsFor(solved.discountCents, targetTotalCents);
  const reached = totals.totalTTCCents === targetTotalCents;
  return {
    totals,
    result: {
      ...solved,
      status: reached ? "exact" : solved.status,
      achievedTotalCents: totals.totalTTCCents,
      targetTotalCents,
      vatAdjusted: reached && solved.status !== "exact",
    },
  };
}

type DocumentTargetTotalInputProps = {
  currency: string;
  value: string;
  onChange: (value: string) => void;
  result: TargetTotalResolution | null;
};

export function DocumentTargetTotalInput({
  currency,
  value,
  onChange,
  result,
}: DocumentTargetTotalInputProps) {
  const format = (cents: number) => formatCurrency(fromCents(cents, currency), currency);
  let hint: { text: string; warning: boolean } | null = null;
  if (result) {
    switch (result.status) {
      case "above_undiscounted_total":
        hint = {
          text: `Le prix final dépasse le total sans remise (${format(result.achievedTotalCents)}) : aucune remise appliquée.`,
          warning: true,
        };
        break;
      case "below_minimum_total":
        hint = {
          text: `Prix final impossible : le total minimum est ${format(result.achievedTotalCents)}.`,
          warning: true,
        };
        break;
      case "approximate":
        hint = {
          text: `Total exact impossible à cause des arrondis : total le plus proche ${format(result.achievedTotalCents)}.`,
          warning: true,
        };
        break;
      case "exact":
        hint = {
          text: `Remise calculée : ${format(result.discountCents)} HT.` +
            (result.vatAdjusted ? " TVA arrondie au millime près pour atteindre le total exact." : ""),
          warning: false,
        };
        break;
    }
  }

  return (
    <div className="space-y-2 min-w-0">
      <label className="label" htmlFor="globalTargetTotal">
        {`Ou prix final souhaité (TTC, ${currency})`}
      </label>
      <DocumentDecimalInput
        id="globalTargetTotal"
        name="globalTargetTotal"
        min="0"
        placeholder="Saisissez le total TTC voulu, la remise est calculée"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {hint ? (
        <p
          className={
            hint.warning
              ? "text-xs text-amber-600 dark:text-amber-400"
              : "text-xs text-zinc-500 dark:text-zinc-400"
          }
        >
          {hint.text}
        </p>
      ) : null}
    </div>
  );
}
