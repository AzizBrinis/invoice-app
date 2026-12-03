"use client";

import { DocumentDecimalInput } from "@/components/document-decimal-input";
import {
  DocumentTargetTotalInput,
  resolveTargetTotalDiscount,
} from "@/components/document-target-total-input";
import { documentDecimalNumber, parseDocumentAmount } from "@/lib/document-precision";
import { DocumentLinePriceInput, DocumentVatSelect } from "@/components/document-line-price-input";
import { documentLinePricePayload, restoreDocumentLineTTC } from "@/lib/document-line-pricing";
import { getProductVatRates } from "@/lib/product-price-input";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { useRouter } from "next/navigation";
import type { Client, Product } from "@/lib/db/prisma";
import { calculateDocumentTotals, calculateLineTotals } from "@/lib/documents";
import { toCents, fromCents } from "@/lib/money";
import { formatCurrency } from "@/lib/formatters";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { InvoiceStatus } from "@/lib/db/prisma";
import {
  CURRENCY_CODES,
  type CurrencyInfo,
  type CurrencyCode,
} from "@/lib/currency";
import { resolveProductDiscount } from "@/lib/product-pricing";
import { normalizeTaxConfiguration, type TaxConfiguration } from "@/lib/taxes";
import { submitInvoiceFormAction } from "@/app/(app)/factures/actions";
import {
  INITIAL_INVOICE_FORM_STATE,
  type InvoiceFormState,
} from "@/app/(app)/factures/form-state";
import { Alert } from "@/components/ui/alert";
import { useToast } from "@/components/ui/toast-provider";
import type { Route } from "next";
import type { InvoiceDetail } from "@/server/invoices";

type InvoiceLineForm = {
  id?: string;
  productId?: string | null;
  description: string;
  quantity: number;
  unit: string;
  unitPrice: number | string;
  unitPriceTTC?: number | string;
  vatRate: number;
  discountRate?: number | string | null;
  discountAmount?: number | null;
  fodecRate?: number | null;
};

type InvoiceEditorProps = {
  submitLabel: string;
  clients: Client[];
  products: Product[];
  defaultCurrency: CurrencyCode;
  currencyOptions: CurrencyInfo[];
  taxConfiguration: TaxConfiguration;
  defaultInvoice?: InvoiceDetail;
  redirectTo?: string;
};

const STATUS_OPTIONS: { value: InvoiceStatus; label: string }[] = [
  { value: "BROUILLON", label: "Brouillon" },
  { value: "ENVOYEE", label: "Envoyée" },
  { value: "PAYEE", label: "Payée" },
  { value: "PARTIELLE", label: "Partielle" },
  { value: "RETARD", label: "En retard" },
  { value: "ANNULEE", label: "Annulée" },
];

function normalizeCurrencyCode(
  value: string | null | undefined,
  fallback: CurrencyCode,
): CurrencyCode {
  if (!value) {
    return fallback;
  }
  const upperValue = value.toUpperCase();
  if ((CURRENCY_CODES as readonly string[]).includes(upperValue)) {
    return upperValue as CurrencyCode;
  }
  return fallback;
}

function formatDateInputValue(
  value: Date | string | null | undefined,
  fallback = "",
): string {
  if (!value) {
    return fallback;
  }
  const date = typeof value === "string" ? new Date(value) : value;
  return Number.isNaN(date.getTime())
    ? fallback
    : date.toISOString().slice(0, 10);
}

function SubmitButton({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" loading={pending}>
      {label}
    </Button>
  );
}

export function InvoiceEditor({
  submitLabel,
  clients,
  products,
  defaultCurrency,
  currencyOptions,
  taxConfiguration,
  defaultInvoice,
  redirectTo,
}: InvoiceEditorProps) {
  const router = useRouter();
  const { addToast } = useToast();
  const [formState, formAction] = useActionState<InvoiceFormState, FormData>(
    submitInvoiceFormAction,
    INITIAL_INVOICE_FORM_STATE,
  );
  const initialCurrency = normalizeCurrencyCode(
    defaultInvoice?.currency,
    defaultCurrency,
  );
  const invoiceTaxConfig = defaultInvoice?.taxConfiguration
    ? normalizeTaxConfiguration(defaultInvoice.taxConfiguration)
    : null;
  const isNewInvoice = !defaultInvoice;
  const [clientId, setClientId] = useState(defaultInvoice?.clientId ?? clients[0]?.id ?? "");
  const [status, setStatus] = useState<InvoiceStatus>(defaultInvoice?.status ?? "BROUILLON");
  const [reference, setReference] = useState(defaultInvoice?.reference ?? "");
  const [customNumber, setCustomNumber] = useState(defaultInvoice?.number ?? "");
  const today = formatDateInputValue(new Date());
  const initialIssueDate = defaultInvoice
    ? formatDateInputValue(defaultInvoice.issueDate, today)
    : today;
  const initialDueDate = defaultInvoice?.dueDate
    ? formatDateInputValue(defaultInvoice.dueDate)
    : "";
  const [issueDate, setIssueDate] = useState(initialIssueDate);
  const [dueDate, setDueDate] = useState(initialDueDate);
  const [currency, setCurrency] = useState<CurrencyCode>(initialCurrency);
  const [globalDiscountRate, setGlobalDiscountRate] = useState<number | string>(
    defaultInvoice?.globalDiscountRate ?? "",
  );
  const [globalDiscountAmountManual, setGlobalDiscountAmountManual] = useState<
    number | string
  >(
    defaultInvoice?.globalDiscountRate == null && defaultInvoice?.globalDiscountAmountCents != null
      ? fromCents(defaultInvoice.globalDiscountAmountCents, initialCurrency)
      : "",
  );
  // Final price (TTC) typed by the user: the global discount is derived from it.
  const [globalTargetTotal, setGlobalTargetTotal] = useState(
    invoiceTaxConfig?.targetTotalTTCCents != null
      ? String(fromCents(invoiceTaxConfig.targetTotalTTCCents, initialCurrency))
      : "",
  );
  const [lateFeeRate, setLateFeeRate] = useState<number | string>(
    defaultInvoice?.lateFeeRate ?? "",
  );
  const [notes, setNotes] = useState(defaultInvoice?.notes ?? "");
  const [terms, setTerms] = useState(defaultInvoice?.terms ?? "");
  const defaultLineFodecRate =
    taxConfiguration.fodec.enabled && taxConfiguration.fodec.application === "line"
      ? invoiceTaxConfig?.fodec.rate ?? taxConfiguration.fodec.rate
      : null;
  const [applyFodec, setApplyFodec] = useState(
    invoiceTaxConfig?.fodec.enabled ??
      (taxConfiguration.fodec.enabled && taxConfiguration.fodec.autoApply),
  );
  const [documentFodecRate, setDocumentFodecRate] = useState<number | "">(
    taxConfiguration.fodec.application === "document"
      ? invoiceTaxConfig?.fodec.rate ?? taxConfiguration.fodec.rate
      : "",
  );
  const [applyTimbre, setApplyTimbre] = useState(
    invoiceTaxConfig?.timbre.enabled ??
      (taxConfiguration.timbre.enabled && taxConfiguration.timbre.autoApply),
  );
  const [timbreAmount, setTimbreAmount] = useState<number>(
    fromCents(
      invoiceTaxConfig?.timbre.amountCents ?? taxConfiguration.timbre.amountCents,
      initialCurrency,
    ),
  );

  const initialLines: InvoiceLineForm[] = defaultInvoice
    ? defaultInvoice.lines
        .sort((a, b) => a.position - b.position)
        .map((line) => {
          const hasExplicitDiscountAmount =
            line.discountRate == null && line.discountAmountCents != null;
          return {
            id: line.id,
            productId: line.productId,
            description: line.description,
            quantity: line.quantity,
            unit: line.unit,
            unitPrice: fromCents(line.unitPriceHTCents, initialCurrency),
            unitPriceTTC: restoreDocumentLineTTC(invoiceTaxConfig, line.position, initialCurrency),
            vatRate: line.vatRate,
            discountRate: Number.isFinite(documentDecimalNumber(line.discountRate)) ? documentDecimalNumber(line.discountRate) : undefined,
            discountAmount: hasExplicitDiscountAmount
              ? fromCents(line.discountAmountCents ?? 0, initialCurrency)
              : undefined,
            fodecRate:
              taxConfiguration.fodec.application === "line" &&
              taxConfiguration.fodec.enabled
                ? line.fodecRate ?? taxConfiguration.fodec.rate
                : null,
          };
        })
    : [createEmptyLine(products[0], defaultLineFodecRate, initialCurrency, getProductVatRates(taxConfiguration)[0]?.rate ?? 0)];

  const [lines, setLines] = useState<InvoiceLineForm[]>(initialLines);
  const payloadRef = useRef<HTMLInputElement>(null);
  const fieldErrors = formState.fieldErrors ?? {};

  const lineErrors = useMemo(() => {
    const map = new Map<number, Record<string, string>>();
    const alias: Record<string, string> = {
      unitPriceHTCents: "unitPrice",
      unitPriceTTCCents: "unitPrice",
      discountAmountCents: "discountAmount",
    };
    const source = formState.issueMap ?? {};
    Object.entries(source).forEach(([path, message]) => {
      if (!path.startsWith("lines.")) return;
      const segments = path.split(".");
      const index = Number(segments[1]);
      const field = segments[2];
      if (Number.isNaN(index) || !field) {
        return;
      }
      if (!map.has(index)) {
        map.set(index, {});
      }
      const key = alias[field] ?? field;
      map.get(index)![key] = message;
    });
    return map;
  }, [formState.issueMap]);
  const linesErrorMessage = fieldErrors.lines;

  useEffect(() => {
    if (formState.status === "success" && formState.invoiceId) {
      addToast({
        variant: "success",
        title: formState.message ?? "Facture enregistrée",
      });
      const baseDestination =
        redirectTo && redirectTo.startsWith("/")
          ? redirectTo
          : `/factures/${formState.invoiceId}`;
      const destination = baseDestination.includes(":id")
        ? baseDestination.replace(":id", formState.invoiceId)
        : baseDestination === "/factures"
          ? baseDestination
          : `/factures/${formState.invoiceId}`;
      const typedDestination = destination as Route;
      router.push(typedDestination);
    }
  }, [
    addToast,
    formState.invoiceId,
    formState.message,
    formState.status,
    redirectTo,
    router,
  ]);

  const totals = useMemo(() => {
    const rateValue =
      Number.isFinite(documentDecimalNumber(globalDiscountRate)) ? documentDecimalNumber(globalDiscountRate) : undefined;
    const manualAmountCents =
      globalDiscountAmountManual !== ""
        ? (parseDocumentAmount(globalDiscountAmountManual, currency) || 0)
        : undefined;
    const lineResults = lines.map((line) =>
      calculateLineTotals(
        {
          quantity: line.quantity,
          ...documentLinePricePayload(line, currency, true),
          vatRate: line.vatRate,
          discountRate: Number.isFinite(documentDecimalNumber(line.discountRate)) ? documentDecimalNumber(line.discountRate) : undefined,
          discountAmountCents:
            line.discountAmount != null
              ? parseDocumentAmount(line.discountAmount, currency)
              : undefined,
        },
        {
          fodecRate:
            taxConfiguration.fodec.application === "line" &&
            taxConfiguration.fodec.enabled &&
            applyFodec
              ? line.fodecRate ?? taxConfiguration.fodec.rate
              : null,
          fodecCalculationOrder: taxConfiguration.fodec.calculationOrder,
          roundingMode: taxConfiguration.rounding.line,
        },
      ),
    );

    const totalsFor = (
      discountRate?: number,
      discountAmountCents?: number,
      targetTotalTTCCents?: number,
    ) =>
      calculateDocumentTotals(lineResults, discountRate, discountAmountCents, {
        targetTotalTTCCents,
        taxConfiguration,
        applyFodec,
        applyTimbre,
        documentFodecRate:
          taxConfiguration.fodec.application === "document"
            ? typeof documentFodecRate === "number"
              ? documentFodecRate
              : taxConfiguration.fodec.rate
            : null,
        timbreAmountCents: applyTimbre ? toCents(timbreAmount, currency) : 0,
      });

    const target = resolveTargetTotalDiscount(
      globalTargetTotal,
      currency,
      lineResults.reduce((sum, line) => sum + line.totalHTCents, 0),
      (discountCents, targetTotalTTCCents) =>
        totalsFor(undefined, discountCents, targetTotalTTCCents),
    );
    const targetResult = target?.result ?? null;
    const totalsResult = target
      ? target.totals
      : totalsFor(rateValue, rateValue != null ? undefined : manualAmountCents);

    return {
      computedLines: lineResults,
      totals: totalsResult,
      targetResult,
    };
  }, [
    lines,
    globalDiscountRate,
    globalDiscountAmountManual,
    globalTargetTotal,
    taxConfiguration,
    applyFodec,
    applyTimbre,
    documentFodecRate,
    timbreAmount,
    currency,
  ]);

  const globalDiscountAppliedCents = totals.totals.globalDiscountAppliedCents;
  const globalDiscountAmountDisplay =
    globalDiscountRate !== "" || totals.targetResult
      ? fromCents(globalDiscountAppliedCents, currency)
      : globalDiscountAmountManual;

  const handleLineChange = (index: number, updates: Partial<InvoiceLineForm>) => {
    setLines((prev) => {
      const clone = [...prev];
      clone[index] = { ...clone[index], ...updates };
      return clone;
    });
  };

  const handleDiscountRateChange = (index: number, rawValue: string) => {
    if (rawValue === "") {
      handleLineChange(index, { discountRate: null });
      return;
    }
    handleLineChange(index, {
      discountRate: rawValue,
      discountAmount: undefined,
    });
  };

  const handleProductSelect = (index: number, productId: string) => {
    const product = products.find((p) => p.id === productId);
    if (!product) {
      handleLineChange(index, { productId: null });
      return;
    }
    const discount = resolveProductDiscount(product);
    handleLineChange(index, {
      productId: product.id,
      description: product.name,
      unitPrice: fromCents(product.priceHTCents, currency),
      unitPriceTTC: product.priceTTCCents != null ? fromCents(product.priceTTCCents, currency) : undefined,
      vatRate: product.vatRate,
      unit: product.unit,
      discountRate: discount.discountRate ?? undefined,
      discountAmount:
        discount.discountAmountCents != null
          ? fromCents(discount.discountAmountCents, currency)
          : undefined,
      fodecRate:
        taxConfiguration.fodec.application === "line" &&
        taxConfiguration.fodec.enabled &&
        applyFodec
          ? taxConfiguration.fodec.rate
          : null,
    });
  };

  const addLine = () => {
    setLines((prev) => [...prev, createEmptyLine(products[0], defaultLineFodecRate, currency, getProductVatRates(taxConfiguration)[0]?.rate ?? 0)]);
  };

  const removeLine = (index: number) => {
    setLines((prev) => prev.filter((_, idx) => idx !== index));
  };

  const duplicateLine = (index: number) => {
    setLines((prev) => {
      const line = prev[index];
      return [
        ...prev.slice(0, index + 1),
        { ...line, id: undefined },
        ...prev.slice(index + 1),
      ];
    });
  };

  const buildPayload = () => {
    const normalizedNumber = customNumber.trim();
    return {
      id: defaultInvoice?.id,
      number: normalizedNumber || defaultInvoice?.number,
      clientId,
      status,
      reference: reference || null,
      issueDate,
      dueDate: dueDate || null,
      currency,
      globalDiscountRate: totals.targetResult || globalDiscountRate === ""
        ? null : documentDecimalNumber(globalDiscountRate),
      globalDiscountAmountCents: totals.targetResult
        ? (totals.targetResult.discountCents > 0 ? totals.targetResult.discountCents : null)
        : globalDiscountRate !== "" || globalDiscountAmountManual === ""
          ? null : parseDocumentAmount(globalDiscountAmountManual, currency),
      notes: notes || null,
      terms: terms || null,
      lateFeeRate: lateFeeRate === "" ? null : Number(lateFeeRate),
      lines: lines.map((line, index) => ({
        productId: line.productId ?? null,
        description: (line.description ?? "").trim(),
        quantity: line.quantity,
        unit: (line.unit ?? "").trim() || "unité",
        ...documentLinePricePayload(line, currency),
        vatRate: line.vatRate,
        discountRate: line.discountRate == null || line.discountRate === "" ? null : documentDecimalNumber(line.discountRate),
        discountAmountCents:
          line.discountAmount != null
            ? parseDocumentAmount(line.discountAmount, currency)
            : null,
        fodecRate:
          taxConfiguration.fodec.application === "line" &&
          taxConfiguration.fodec.enabled &&
          applyFodec
            ? line.fodecRate ?? taxConfiguration.fodec.rate
            : null,
        position: index,
      })),
      taxes: {
        applyFodec,
        applyTimbre,
        targetTotalTTCCents: totals.targetResult?.targetTotalCents ?? null,
        documentFodecRate:
          taxConfiguration.fodec.application === "document"
            ? documentFodecRate === ""
              ? null
              : Number(documentFodecRate)
            : null,
        timbreAmountCents: applyTimbre ? toCents(timbreAmount, currency) : 0,
      },
    };
  };

  const target = redirectTo ?? "/factures";

  return (
    <form
      action={formAction}
      onSubmit={() => {
        if (payloadRef.current) {
          payloadRef.current.value = JSON.stringify(buildPayload());
        }
      }}
      className="space-y-6"
    >
      <input ref={payloadRef} type="hidden" name="payload" />
      <input
        type="hidden"
        name="invoiceId"
        value={defaultInvoice?.id ?? ""}
      />
      {formState.status === "error" && formState.message ? (
        <Alert variant="error" title={formState.message} />
      ) : null}
      <input type="hidden" name="redirectTo" value={target} />
      <section className="card space-y-4 p-6">
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-2">
          <label className="label" htmlFor="clientId">
            Client
          </label>
          <select
            id="clientId"
            name="clientId"
            className="input"
            value={clientId}
            onChange={(event) => setClientId(event.target.value)}
            required
            aria-invalid={Boolean(fieldErrors.clientId) || undefined}
            data-invalid={fieldErrors.clientId ? "true" : undefined}
          >
            {clients.map((client) => (
              <option key={client.id} value={client.id}>
                {client.displayName}
              </option>
            ))}
          </select>
          {fieldErrors.clientId ? (
            <p className="text-xs text-red-600 dark:text-red-400">
              {fieldErrors.clientId}
            </p>
          ) : null}
        </div>
          <div className="space-y-2">
            <label className="label" htmlFor="status">
              Statut
            </label>
            <select
              id="status"
              name="status"
              className="input"
              value={status}
              onChange={(event) => setStatus(event.target.value as InvoiceStatus)}
            >
              {STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2">
            <label className="label" htmlFor="reference">
              Référence interne
            </label>
            <Input
              id="reference"
              name="reference"
              value={reference}
              onChange={(event) => setReference(event.target.value)}
              aria-invalid={Boolean(fieldErrors.reference) || undefined}
              data-invalid={fieldErrors.reference ? "true" : undefined}
            />
            {fieldErrors.reference ? (
              <p className="text-xs text-red-600 dark:text-red-400">
                {fieldErrors.reference}
              </p>
            ) : null}
          </div>
          {isNewInvoice ? (
            <div className="space-y-2 sm:col-span-3">
              <label className="label" htmlFor="invoiceNumber">
                Numéro de facture
              </label>
              <Input
                id="invoiceNumber"
                name="number"
                value={customNumber}
                onChange={(event) => setCustomNumber(event.target.value)}
                placeholder="Automatique"
                aria-invalid={Boolean(fieldErrors.number) || undefined}
                data-invalid={fieldErrors.number ? "true" : undefined}
              />
              {fieldErrors.number ? (
                <p className="text-xs text-red-600 dark:text-red-400">
                  {fieldErrors.number}
                </p>
              ) : (
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Laissez vide pour la numérotation automatique.
                </p>
              )}
            </div>
          ) : null}
        </div>

        <div className="grid gap-4 sm:grid-cols-4">
          <div className="space-y-2">
            <label className="label" htmlFor="issueDate">
              Date d&apos;émission
            </label>
            <Input
              id="issueDate"
              name="issueDate"
              type="date"
              value={issueDate}
              onChange={(event) => setIssueDate(event.target.value)}
              required
              aria-invalid={Boolean(fieldErrors.issueDate) || undefined}
              data-invalid={fieldErrors.issueDate ? "true" : undefined}
            />
            {fieldErrors.issueDate ? (
              <p className="text-xs text-red-600 dark:text-red-400">
                {fieldErrors.issueDate}
              </p>
            ) : null}
          </div>
          <div className="space-y-2">
            <label className="label" htmlFor="dueDate">
              Échéance
            </label>
            <Input
              id="dueDate"
              name="dueDate"
              type="date"
              value={dueDate}
              onChange={(event) => setDueDate(event.target.value)}
              aria-invalid={Boolean(fieldErrors.dueDate) || undefined}
              data-invalid={fieldErrors.dueDate ? "true" : undefined}
            />
            {fieldErrors.dueDate ? (
              <p className="text-xs text-red-600 dark:text-red-400">
                {fieldErrors.dueDate}
              </p>
            ) : null}
          </div>
          <div className="space-y-2">
            <label className="label" htmlFor="currency">
              Devise
            </label>
            <select
              id="currency"
              name="currency"
              className="input"
              value={currency}
              onChange={(event) =>
                setCurrency(event.target.value as CurrencyCode)
              }
            >
              {currencyOptions.map((option) => (
                <option key={option.code} value={option.code}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2">
            <label className="label" htmlFor="lateFeeRate">
              Pénalités de retard (%)
            </label>
            <Input
              id="lateFeeRate"
              name="lateFeeRate"
              type="number"
              min="0"
              step="0.5"
              value={lateFeeRate}
              onChange={(event) =>
                setLateFeeRate(
                  event.target.value === ""
                    ? ""
                    : Number(event.target.value),
                )
              }
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-2">
            <label className="label">
              FODEC
            </label>
            <div className="flex items-center gap-3">
              <input
                id="applyFodec"
                name="applyFodec"
                type="checkbox"
                className="h-4 w-4 rounded border border-zinc-300 text-blue-600 focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 dark:border-zinc-700 dark:bg-zinc-900 dark:text-blue-400 dark:focus:ring-offset-zinc-900"
                checked={applyFodec}
                onChange={(event) => setApplyFodec(event.target.checked)}
                disabled={!taxConfiguration.fodec.enabled}
              />
              <label htmlFor="applyFodec" className="label">
                Appliquer la FODEC
              </label>
            </div>
          </div>
          {taxConfiguration.fodec.application === "document" ? (
            <div className="space-y-2">
              <label htmlFor="documentFodecRate" className="label">
                Taux FODEC (%)
              </label>
              <Input
                id="documentFodecRate"
                name="documentFodecRate"
                type="number"
                step="0.1"
                min="0"
                value={documentFodecRate}
                onChange={(event) =>
                  setDocumentFodecRate(
                    event.target.value === "" ? "" : Number(event.target.value),
                  )
                }
                disabled={!applyFodec}
              />
            </div>
          ) : (
            <div className="space-y-2">
              <label className="label">Application</label>
              <p className="text-sm text-zinc-600 dark:text-zinc-300">Appliquée sur chaque ligne</p>
            </div>
          )}

          <div className="space-y-2">
            <label className="label">
              Timbre fiscal
            </label>
            <div className="space-y-2">
              <div className="flex items-center gap-3">
                <input
                  id="applyTimbre"
                  name="applyTimbre"
                  type="checkbox"
                  className="h-4 w-4 rounded border border-zinc-300 text-blue-600 focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 dark:border-zinc-700 dark:bg-zinc-900 dark:text-blue-400 dark:focus:ring-offset-zinc-900"
                  checked={applyTimbre}
                  onChange={(event) => setApplyTimbre(event.target.checked)}
                  disabled={!taxConfiguration.timbre.enabled}
                />
                <label htmlFor="applyTimbre" className="label">
                  Ajouter le timbre fiscal
                </label>
              </div>
              <Input
                id="timbreAmount"
                name="timbreAmount"
                type="number"
                step="0.01"
                min="0"
                value={timbreAmount}
                onChange={(event) =>
                  setTimbreAmount(Number(event.target.value) || 0)
                }
                disabled={!applyTimbre}
              />
            </div>
          </div>
        </div>
        <div className="space-y-4 md:hidden">
          {lines.map((line, index) => {
            const computed = totals.computedLines[index];
            const lineError = lineErrors.get(index) ?? {};
            const productInputId = `mobile-product-${index}`;
            const descriptionId = `mobile-description-${index}`;
            const quantityId = `mobile-quantity-${index}`;
            const unitId = `mobile-unit-${index}`;
            const unitPriceId = `mobile-unit-price-${index}`;
            const discountId = `mobile-discount-${index}`;
            const fodecId = `mobile-fodec-${index}`;
            const vatId = `mobile-vat-${index}`;
            return (
              <article
                key={`mobile-line-${index}`}
                className="rounded-xl border border-zinc-200 bg-white p-4 text-sm shadow-sm dark:border-zinc-800 dark:bg-zinc-900/40"
              >
                <div className="space-y-4">
                  <div className="space-y-1">
                    <label className="label" htmlFor={productInputId}>
                      Produit
                    </label>
                    <select
                      id={productInputId}
                      className="input"
                      value={line.productId ?? ""}
                      onChange={(event) => handleProductSelect(index, event.target.value)}
                    >
                      <option value="">Personnalisé</option>
                      {products.map((product) => (
                        <option key={product.id} value={product.id}>
                          {product.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="label" htmlFor={descriptionId}>
                      Description
                    </label>
                    <Textarea
                      id={descriptionId}
                      rows={3}
                      value={line.description}
                      onChange={(event) => handleLineChange(index, { description: event.target.value })}
                      aria-invalid={Boolean(lineError.description) || undefined}
                      data-invalid={lineError.description ? "true" : undefined}
                    />
                    {lineError.description ? (
                      <p className="text-xs text-red-600 dark:text-red-400">{lineError.description}</p>
                    ) : null}
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="label" htmlFor={quantityId}>
                        Quantité
                      </label>
                      <Input
                        id={quantityId}
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={line.quantity}
                        onChange={(event) => handleLineChange(index, { quantity: Number(event.target.value) })}
                        aria-invalid={Boolean(lineError.quantity) || undefined}
                        data-invalid={lineError.quantity ? "true" : undefined}
                      />
                      {lineError.quantity ? (
                        <p className="text-xs text-red-600 dark:text-red-400">{lineError.quantity}</p>
                      ) : null}
                    </div>
                    <div className="space-y-1">
                      <label className="label" htmlFor={unitId}>
                        Unité
                      </label>
                      <Input
                        id={unitId}
                        value={line.unit}
                        onChange={(event) => handleLineChange(index, { unit: event.target.value })}
                        aria-invalid={Boolean(lineError.unit) || undefined}
                        data-invalid={lineError.unit ? "true" : undefined}
                      />
                      {lineError.unit ? (
                        <p className="text-xs text-red-600 dark:text-red-400">{lineError.unit}</p>
                      ) : null}
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="label" htmlFor={unitPriceId}>
                        {`Prix unitaire (${currency})`}
                      </label>
                      <DocumentLinePriceInput id={unitPriceId} line={line} currency={currency} error={lineError.unitPrice}
                        onChange={(updates) => handleLineChange(index, updates)} />
                    </div>
                    <div className="space-y-1">
                      <label className="label" htmlFor={discountId}>
                        Remise (%)
                      </label>
                      <DocumentDecimalInput
                        id={discountId}
                        min="0"
                        max="100"
                        value={line.discountRate ?? ""}
                        onChange={(event) => handleDiscountRateChange(index, event.target.value)}
                        aria-invalid={Boolean(lineError.discountRate) || undefined}
                        data-invalid={lineError.discountRate ? "true" : undefined}
                      />
                      {lineError.discountRate ? (
                        <p className="text-xs text-red-600 dark:text-red-400">{lineError.discountRate}</p>
                      ) : null}
                    </div>
                  </div>
                  {taxConfiguration.fodec.application === "line" && taxConfiguration.fodec.enabled ? (
                    <div className="space-y-1">
                      <label className="label" htmlFor={fodecId}>
                        FODEC (%)
                      </label>
                      <Input
                        id={fodecId}
                        type="number"
                        min="0"
                        step="0.1"
                        value={line.fodecRate ?? ""}
                        onChange={(event) =>
                          handleLineChange(index, {
                            fodecRate: event.target.value === "" ? null : Number(event.target.value),
                          })
                        }
                        disabled={!applyFodec}
                        aria-invalid={Boolean(lineError.fodecRate) || undefined}
                        data-invalid={lineError.fodecRate ? "true" : undefined}
                      />
                      {lineError.fodecRate ? (
                        <p className="text-xs text-red-600 dark:text-red-400">{lineError.fodecRate}</p>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="space-y-1">
                    <label className="label" htmlFor={vatId}>
                      TVA (%)
                    </label>
                    <DocumentVatSelect id={vatId} value={line.vatRate} config={taxConfiguration} error={lineError.vatRate}
                        onChange={(vatRate) => handleLineChange(index, { vatRate })} />
                    {lineError.vatRate ? (
                      <p className="text-xs text-red-600 dark:text-red-400">{lineError.vatRate}</p>
                    ) : null}
                  </div>
                </div>
                <div className="mt-4 flex flex-col gap-3 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                  <div className="flex items-center justify-between">
                    <span className="text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                      Total TTC
                    </span>
                    <span className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                      {formatCurrency(fromCents(computed.totalTTCCents, currency), currency)}
                    </span>
                  </div>
                  <div className="flex flex-col gap-2 min-[420px]:flex-row">
                    <Button
                      type="button"
                      variant="secondary"
                      className="w-full min-[420px]:w-auto"
                      onClick={() => duplicateLine(index)}
                    >
                      Dupliquer
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className="w-full min-[420px]:w-auto text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300"
                      onClick={() => removeLine(index)}
                      disabled={lines.length <= 1}
                    >
                      Supprimer
                    </Button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <section className="card space-y-4 p-6">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Lignes de facturation</h2>
          <Button
            type="button"
            variant="secondary"
            onClick={addLine}
            className="w-full md:w-auto"
          >
            Ajouter une ligne
          </Button>
        </div>
        {linesErrorMessage ? (
          <Alert variant="error" title={linesErrorMessage} />
        ) : null}
        <div className="hidden md:block md:overflow-x-auto">
          <table className="min-w-full divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
            <thead className="bg-zinc-50 text-xs uppercase text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400">
              <tr>
                <th className="px-3 py-2 text-left">Produit</th>
                <th className="px-3 py-2 text-left">Description</th>
                <th className="px-3 py-2 text-left">Qté</th>
                <th className="px-3 py-2 text-left">Unité</th>
                <th className="px-3 py-2 text-left">{`Prix unitaire (${currency})`}</th>
                <th className="px-3 py-2 text-left">Remise (%)</th>
                {taxConfiguration.fodec.application === "line" && taxConfiguration.fodec.enabled && (
                  <th className="px-3 py-2 text-left">FODEC (%)</th>
                )}
                <th className="px-3 py-2 text-left">TVA (%)</th>
                <th className="px-3 py-2 text-right">Total TTC</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {lines.map((line, index) => {
                const computed = totals.computedLines[index];
                const lineError = lineErrors.get(index) ?? {};
                return (
                  <tr key={index} className="transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-800">
                    <td className="px-3 py-2">
                      <select
                        className="input"
                        value={line.productId ?? ""}
                        onChange={(event) => handleProductSelect(index, event.target.value)}
                      >
                        <option value="">Personnalisé</option>
                        {products.map((product) => (
                          <option key={product.id} value={product.id}>
                            {product.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-3 py-2">
                      <Textarea
                        rows={2}
                        value={line.description}
                        onChange={(event) =>
                          handleLineChange(index, { description: event.target.value })
                        }
                        aria-invalid={Boolean(lineError.description) || undefined}
                        data-invalid={lineError.description ? "true" : undefined}
                      />
                      {lineError.description ? (
                        <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                          {lineError.description}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">
                      <Input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={line.quantity}
                        onChange={(event) =>
                          handleLineChange(index, { quantity: Number(event.target.value) })
                        }
                        aria-invalid={Boolean(lineError.quantity) || undefined}
                        data-invalid={lineError.quantity ? "true" : undefined}
                      />
                      {lineError.quantity ? (
                        <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                          {lineError.quantity}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">
                      <Input
                        value={line.unit}
                        onChange={(event) => handleLineChange(index, { unit: event.target.value })}
                        aria-invalid={Boolean(lineError.unit) || undefined}
                        data-invalid={lineError.unit ? "true" : undefined}
                      />
                      {lineError.unit ? (
                        <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                          {lineError.unit}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">
                      <DocumentLinePriceInput line={line} currency={currency} error={lineError.unitPrice}
                        onChange={(updates) => handleLineChange(index, updates)} />
                    </td>
                    <td className="px-3 py-2">
                      <DocumentDecimalInput
                        min="0"
                        max="100"
                        value={line.discountRate ?? ""}
                        onChange={(event) =>
                          handleDiscountRateChange(index, event.target.value)
                        }
                        aria-invalid={Boolean(lineError.discountRate) || undefined}
                        data-invalid={lineError.discountRate ? "true" : undefined}
                      />
                      {lineError.discountRate ? (
                        <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                          {lineError.discountRate}
                        </p>
                      ) : null}
                    </td>
                    {taxConfiguration.fodec.application === "line" && taxConfiguration.fodec.enabled && (
                      <td className="px-3 py-2">
                        <Input
                          type="number"
                          min="0"
                          step="0.1"
                          value={line.fodecRate ?? ""}
                          onChange={(event) =>
                            handleLineChange(index, {
                              fodecRate:
                                event.target.value === ""
                                  ? null
                                  : Number(event.target.value),
                            })
                          }
                          disabled={!applyFodec}
                          aria-invalid={Boolean(lineError.fodecRate) || undefined}
                          data-invalid={lineError.fodecRate ? "true" : undefined}
                        />
                        {lineError.fodecRate ? (
                          <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                            {lineError.fodecRate}
                          </p>
                        ) : null}
                      </td>
                    )}
                    <td className="px-3 py-2">
                      <DocumentVatSelect value={line.vatRate} config={taxConfiguration} error={lineError.vatRate}
                        onChange={(vatRate) => handleLineChange(index, { vatRate })} />
                      {lineError.vatRate ? (
                        <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                          {lineError.vatRate}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 text-right font-medium text-zinc-700 dark:text-zinc-100">
                      {formatCurrency(fromCents(computed.totalTTCCents, currency), currency)}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <div className="flex justify-end gap-2">
                        <Button
                          type="button"
                          variant="secondary"
                          className="px-2 py-1 text-xs"
                          onClick={() => duplicateLine(index)}
                        >
                          Dupliquer
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          className="px-2 py-1 text-xs text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300"
                          onClick={() => removeLine(index)}
                          disabled={lines.length <= 1}
                        >
                          Supprimer
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <div className="card space-y-4 p-6">
          <h3 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Remise & mentions</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <label className="label" htmlFor="globalDiscountRate">
                Remise (%)
              </label>
              <DocumentDecimalInput
                id="globalDiscountRate"
                name="globalDiscountRate"
                min="0"
                max="100"
                value={totals.targetResult ? "" : globalDiscountRate}
                onChange={(event) => {
                  setGlobalDiscountRate(event.target.value);
                  setGlobalDiscountAmountManual("");
                  setGlobalTargetTotal("");
                }}
              />
            </div>
            <div className="space-y-2">
              <label className="label" htmlFor="globalDiscountAmount">
                {`Remise (${currency})`}
              </label>
              <DocumentDecimalInput
                id="globalDiscountAmount"
                name="globalDiscountAmount"
                min="0"
                value={globalDiscountAmountDisplay}
                onChange={(event) => {
                  setGlobalDiscountAmountManual(event.target.value);
                  setGlobalDiscountRate("");
                  setGlobalTargetTotal("");
                }}
              />
            </div>
          </div>
          <DocumentTargetTotalInput
            currency={currency}
            value={globalTargetTotal}
            result={totals.targetResult}
            onChange={(value) => {
              setGlobalTargetTotal(value);
              setGlobalDiscountRate("");
              setGlobalDiscountAmountManual("");
            }}
          />

          <div className="space-y-2">
            <label className="label" htmlFor="notes">
              Notes (visible client)
            </label>
            <Textarea
              id="notes"
              name="notes"
              rows={3}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
            />
          </div>

          <div className="space-y-2">
            <label className="label" htmlFor="terms">
              Conditions de paiement
            </label>
            <Textarea
              id="terms"
              name="terms"
              rows={4}
              value={terms}
              onChange={(event) => setTerms(event.target.value)}
            />
          </div>
        </div>

        <div className="card space-y-4 p-6">
          <h3 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Récapitulatif</h3>
          <dl className="space-y-2 text-sm text-zinc-600 dark:text-zinc-300">
            <div className="flex items-center justify-between">
              <dt>Sous-total HT</dt>
              <dd>{formatCurrency(fromCents(totals.totals.subtotalHTCents, currency), currency)}</dd>
            </div>
            <div className="flex items-center justify-between">
              <dt>Remises totales</dt>
              <dd>- {formatCurrency(fromCents(totals.totals.totalDiscountCents, currency), currency)}</dd>
            </div>
            {totals.totals.taxSummary.map((entry, index) => (
              <div key={`${entry.type}-${entry.rate ?? index}`} className="flex flex-col gap-0.5">
                <div className="flex items-center justify-between">
                  <dt>
                    {entry.label}
                    {entry.rate != null ? ` (${entry.rate}%)` : ""}
                  </dt>
                  <dd>{formatCurrency(fromCents(entry.amountCents, currency), currency)}</dd>
                </div>
                {entry.baseCents > 0 && (
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Base: {formatCurrency(fromCents(entry.baseCents, currency), currency)}
                  </p>
                )}
              </div>
            ))}
            <div className="flex items-center justify-between border-t border-zinc-200 pt-2 text-base font-semibold text-zinc-900 dark:border-zinc-800 dark:text-zinc-100">
              <dt>Total TTC</dt>
              <dd>{formatCurrency(fromCents(totals.totals.totalTTCCents, currency), currency)}</dd>
            </div>
          </dl>
        </div>
      </section>

      <div className="flex justify-end">
        <SubmitButton label={submitLabel} />
      </div>
    </form>
  );
}

function createEmptyLine(
  product: Product | undefined,
  defaultFodecRate: number | null | undefined,
  currency: CurrencyCode,
  defaultVatRate: number,
): InvoiceLineForm {
  const discount = product ? resolveProductDiscount(product) : null;
  return {
    productId: product?.id ?? null,
    description: product?.name ?? "",
    quantity: 1,
    unit: product?.unit ?? "unité",
    unitPrice: product ? fromCents(product.priceHTCents, currency) : 0,
    unitPriceTTC: product?.priceTTCCents != null ? fromCents(product.priceTTCCents, currency) : undefined,
    vatRate: product?.vatRate ?? defaultVatRate,
    discountRate: discount?.discountRate ?? undefined,
    discountAmount:
      discount?.discountAmountCents != null
        ? fromCents(discount.discountAmountCents, currency)
        : undefined,
    fodecRate: defaultFodecRate ?? null,
  };
}
