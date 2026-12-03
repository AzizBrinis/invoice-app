"use client";

import { DocumentDecimalInput } from "@/components/document-decimal-input";
import { parseDocumentAmount } from "@/lib/document-precision";
import {
  findGlobalDiscountForTargetTotal,
  type TargetTotalDiscountResult,
} from "@/lib/documents";
import { formatCurrency } from "@/lib/formatters";
import { fromCents } from "@/lib/money";

/**
 * Global discount to apply when the user typed the final price (TTC) they want.
 * Returns null when no usable target was typed, so the editor falls back to
 * the % / amount fields.
 */
export function resolveTargetTotalDiscount(
  targetTotal: string,
  currency: string,
  subtotalHTCents: number,
  totalTTCForDiscount: (discountCents: number) => number,
): TargetTotalDiscountResult | null {
  if (targetTotal.trim() === "") return null;
  const targetCents = parseDocumentAmount(targetTotal, currency);
  if (!Number.isFinite(targetCents)) return null;
  return findGlobalDiscountForTargetTotal(targetCents, subtotalHTCents, totalTTCForDiscount);
}

type DocumentTargetTotalInputProps = {
  currency: string;
  value: string;
  onChange: (value: string) => void;
  result: TargetTotalDiscountResult | null;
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
        hint = { text: `Remise calculée : ${format(result.discountCents)} HT.`, warning: false };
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
