/**
 * Amounts in French words, for "Arrêtée la présente facture à la somme de : …".
 * Traditional spelling (no 1990 rectifications): "vingt et un", "deux cent trente",
 * "quatre-vingts", "deux cents", "mille" invariable, "un million de dinars".
 *
 *   amountInWordsFromCents(1250500, "TND") → "mille deux cent cinquante dinars et cinq cents millimes"
 */
import { getCurrencyInfo } from "@/lib/currency";

/** code → [singular, plural, sub-unit singular, sub-unit plural] */
const CURRENCY_WORDS: Record<string, [string, string, string, string]> = {
  TND: ["dinar", "dinars", "millime", "millimes"],
  EUR: ["euro", "euros", "centime", "centimes"],
  USD: ["dollar américain", "dollars américains", "cent", "cents"],
  GBP: ["livre sterling", "livres sterling", "penny", "pence"],
  CAD: ["dollar canadien", "dollars canadiens", "cent", "cents"],
};

const UNITS = [
  "zéro", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf",
  "dix", "onze", "douze", "treize", "quatorze", "quinze", "seize", "dix-sept", "dix-huit", "dix-neuf",
];
const TENS: Record<number, string> = {
  2: "vingt",
  3: "trente",
  4: "quarante",
  5: "cinquante",
  6: "soixante",
  8: "quatre-vingt",
};

function belowHundred(n: number, final: boolean): string {
  if (n < 20) return UNITS[n];
  const ten = Math.floor(n / 10);
  const unit = n % 10;
  if (ten === 7 || ten === 9) {
    const base = ten === 7 ? "soixante" : "quatre-vingt";
    return base + (ten === 7 && unit === 1 ? " et " : "-") + UNITS[10 + unit];
  }
  const word = TENS[ten];
  if (unit === 0) return ten === 8 && final ? "quatre-vingts" : word;
  if (unit === 1 && ten !== 8) return `${word} et un`;
  return `${word}-${UNITS[unit]}`;
}

/** `final`: the number ends here ("quatre-vingts", "deux cents" take an s only then). */
function belowThousand(n: number, final: boolean): string {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  const words: string[] = [];
  if (hundreds > 0) {
    words.push(hundreds === 1 ? "cent" : `${UNITS[hundreds]} cent${rest === 0 && final ? "s" : ""}`);
  }
  if (rest > 0 || hundreds === 0) words.push(belowHundred(rest, final));
  return words.join(" ");
}

/** Whole number in French words. */
export function numberInWords(value: number): string {
  let n = Math.trunc(value);
  if (n < 0) return `moins ${numberInWords(-n)}`;
  if (n < 1000) return belowThousand(n, true);
  const parts: string[] = [];
  const scales: Array<[number, string, string]> = [
    [1_000_000_000, "milliard", "milliards"],
    [1_000_000, "million", "millions"],
  ];
  for (const [scale, singular, plural] of scales) {
    if (n >= scale) {
      const count = Math.floor(n / scale);
      parts.push(`${numberInWords(count)} ${count > 1 ? plural : singular}`);
      n %= scale;
    }
  }
  if (n >= 1000) {
    const count = Math.floor(n / 1000);
    parts.push(count === 1 ? "mille" : `${belowThousand(count, false)} mille`);
    n %= 1000;
  }
  if (n > 0) parts.push(belowThousand(n, true));
  return parts.join(" ");
}

/**
 * Amount stored in minor units (cents / millimes, as in the database) in words,
 * with the currency names. Empty string for an invalid amount.
 */
export function amountInWordsFromCents(amountCents: number, currencyCode?: string | null): string {
  if (!Number.isFinite(amountCents)) return "";
  const cents = Math.round(Math.abs(amountCents));
  const info = getCurrencyInfo(currencyCode ?? undefined);
  const factor = 10 ** Math.max(info.decimals, 0);
  const whole = Math.floor(cents / factor);
  const sub = cents % factor;
  const names = CURRENCY_WORDS[info.code];
  const wholeWords = numberInWords(whole);
  let text: string;
  if (!names) {
    text = `${wholeWords} ${info.code}`;
    if (sub > 0) text += ` et ${numberInWords(sub)} / ${factor}`;
  } else {
    const de = /(millions?|milliards?)$/.test(wholeWords) ? " de " : " ";
    text = wholeWords + de + (whole > 1 ? names[1] : names[0]);
    if (sub > 0) text += ` et ${numberInWords(sub)} ${sub > 1 ? names[3] : names[2]}`;
  }
  return amountCents < 0 ? `moins ${text}` : text;
}
