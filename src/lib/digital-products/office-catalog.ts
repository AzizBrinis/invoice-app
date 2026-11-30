/**
 * Microsoft Office licence catalogue (perpetual retail product keys).
 *
 * Pure data, safe to import from client components. The SKU is the stable
 * identifier stored in the database, accepted by the licence API and selected
 * on the PrestaShop product; never rename an existing SKU (add a new one).
 */

export const OFFICE_EDITIONS = ["pro-plus-2021"] as const;
export type OfficeEdition = (typeof OFFICE_EDITIONS)[number];

export type OfficeVariant = {
  sku: string;
  family: "office";
  edition: OfficeEdition;
  devices: 1;
  /** Perpetual licence. */
  durationMonths: null;
  /** e.g. "Office Pro Plus 2021 | Licence perpétuelle | 1 PC" */
  label: string;
  shortLabel: string;
};

export type OfficeEditionDetails = {
  /** "Office Pro Plus 2021" (admin sections) */
  display: string;
  /** "Microsoft Office Professionnel Plus 2021" (customer document) */
  fullName: string;
  /** Official Microsoft installer (French). */
  downloadUrl: string;
};

export const OFFICE_EDITION_DETAILS: Readonly<Record<OfficeEdition, OfficeEditionDetails>> = Object.freeze({
  "pro-plus-2021": {
    display: "Office Pro Plus 2021",
    fullName: "Microsoft Office Professionnel Plus 2021",
    downloadUrl:
      "https://officecdn.microsoft.com/db/492350f6-3a01-4f97-b9c0-c7c6ddf67d60/media/fr-FR/ProPlus2021Retail.img",
  },
});

export const OFFICE_PRO_PLUS_2021_SKU = "office-pro-plus-2021";

export const OFFICE_VARIANTS: readonly OfficeVariant[] = Object.freeze([
  Object.freeze({
    sku: OFFICE_PRO_PLUS_2021_SKU,
    family: "office" as const,
    edition: "pro-plus-2021" as const,
    devices: 1 as const,
    durationMonths: null,
    label: "Office Pro Plus 2021 | Licence perpétuelle | 1 PC",
    shortLabel: "Pro Plus 2021 · 1 PC",
  }),
]);

const VARIANTS_BY_SKU = new Map(OFFICE_VARIANTS.map((variant) => [variant.sku, variant]));

export function getOfficeVariant(sku: string | null | undefined): OfficeVariant | null {
  if (!sku) return null;
  return VARIANTS_BY_SKU.get(sku) ?? null;
}

export function isOfficeSku(sku: unknown): sku is string {
  return typeof sku === "string" && VARIANTS_BY_SKU.has(sku);
}
