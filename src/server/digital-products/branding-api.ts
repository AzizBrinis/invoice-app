import { randomUUID } from "node:crypto";
import { z } from "zod";
import { loadLicenceApiConfig } from "@/server/digital-products/api-config";
import {
  authenticateLicenceApiRequest,
  baseHeaders,
  errorResponse,
  type LicenceApiDeps,
  type LogFields,
} from "@/server/digital-products/api";
import { safeErrorName } from "@/server/integrations/prestashop/service";
import { postgresPrestashopInvoiceStore } from "@/server/integrations/prestashop/store";
import { getSettings } from "@/server/settings";

/**
 * Signed, server-to-server branding export (DPLIC1, same keys as the licence
 * API).
 *
 *   POST /api/integrations/digital-products/branding
 *   { "schemaVersion": 1 }
 *
 * Used ONCE by the shop module to seed the logo, signature and stamp of its
 * "Quittance de paiement" PDF. After that the shop keeps its own copies (and
 * lets employees replace them): nothing on the shop depends on this endpoint.
 * Answers the three images as base64 (PNG, JPEG, WebP or GIF only), each one
 * null when it is not set in Paramètres. Read-only.
 */

export const brandingPayloadSchema = z.object({ schemaVersion: z.literal(1) }).strict();

const ALLOWED_MIME = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
type AllowedMime = (typeof ALLOWED_MIME)[number];
/** Matches the settings' own inline limit (1 000 000 characters of data URL). */
export const MAX_BRANDING_IMAGE_BYTES = 1_000_000;
const LOGO_FETCH_TIMEOUT_MS = 5_000;

export type BrandingImage = { mime: AllowedMime; data: string };

export type BrandingSource = {
  companyName: string | null;
  logoData: string | null;
  logoUrl: string | null;
  signatureImage: string | null;
  stampImage: string | null;
};

export type BrandingDeps = Pick<LicenceApiDeps, "loadConfig" | "nonces" | "random" | "log"> & {
  loadBranding: (tenantUserId: string) => Promise<BrandingSource>;
  fetchImage: (url: string) => Promise<BrandingImage | null>;
};

function normalizeMime(value: string): AllowedMime | null {
  const mime = value.trim().toLowerCase().replace("image/jpg", "image/jpeg");
  return (ALLOWED_MIME as readonly string[]).includes(mime) ? (mime as AllowedMime) : null;
}

/** Magic bytes must agree with the declared type: never forward anything else. */
function sniff(bytes: Uint8Array): AllowedMime | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") return "image/webp";
  if (bytes.length >= 6 && String.fromCharCode(...bytes.slice(0, 4)) === "GIF8") return "image/gif";
  return null;
}

function fromBytes(bytes: Uint8Array): BrandingImage | null {
  if (bytes.length === 0 || bytes.length > MAX_BRANDING_IMAGE_BYTES) return null;
  const mime = sniff(bytes);
  return mime ? { mime, data: Buffer.from(bytes).toString("base64") } : null;
}

/** Inline settings images are data URLs ("data:image/png;base64,…"). */
export function parseDataUrlImage(value: string | null | undefined): BrandingImage | null {
  if (!value) return null;
  const match = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(value.trim());
  if (!match || !normalizeMime(match[1])) return null;
  return fromBytes(new Uint8Array(Buffer.from(match[2].replace(/\s+/g, ""), "base64")));
}

async function fetchRemoteImage(url: string): Promise<BrandingImage | null> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  const response = await fetch(parsed, {
    redirect: "error",
    signal: AbortSignal.timeout(LOGO_FETCH_TIMEOUT_MS),
    headers: { Accept: ALLOWED_MIME.join(", ") },
  });
  if (!response.ok) return null;
  const length = Number(response.headers.get("content-length") ?? "0");
  if (length > MAX_BRANDING_IMAGE_BYTES) return null;
  return fromBytes(new Uint8Array(await response.arrayBuffer()));
}

const defaultDeps: BrandingDeps = {
  loadConfig: () => loadLicenceApiConfig(),
  nonces: postgresPrestashopInvoiceStore,
  random: Math.random,
  loadBranding: async (tenantUserId) => {
    const settings = await getSettings(tenantUserId);
    return {
      companyName: settings.companyName ?? null,
      logoData: settings.logoData ?? null,
      logoUrl: settings.logoUrl ?? null,
      signatureImage: settings.signatureImage ?? null,
      stampImage: settings.stampImage ?? null,
    };
  },
  fetchImage: fetchRemoteImage,
  log: (level, event, fields) => console[level]("[digital-branding]", { event, ...fields }),
};

export async function handleBrandingRequest(request: Request, overrides: Partial<BrandingDeps> = {}): Promise<Response> {
  const deps: BrandingDeps = { ...defaultDeps, ...overrides };
  const requestId = randomUUID();
  const logContext: LogFields = { requestId };
  const log = (level: "info" | "warn" | "error", event: string, fields: LogFields = {}) =>
    deps.log(level, event, { ...logContext, ...fields });

  const auth = await authenticateLicenceApiRequest(request, deps, { requestId, log, logContext, rateBucket: "branding" });
  if ("response" in auth) return auth.response;

  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(auth.rawBody));
  } catch {
    return errorResponse(requestId, 400, "INVALID_JSON", "Corps JSON invalide.");
  }
  if (!brandingPayloadSchema.safeParse(json).success) {
    return errorResponse(requestId, 422, "VALIDATION_FAILED", "Données invalides.");
  }

  let source: BrandingSource;
  try {
    source = await deps.loadBranding(auth.config.tenantUserId);
  } catch (error) {
    log("error", "branding_failed", { error: safeErrorName(error) });
    return errorResponse(requestId, 500, "INTERNAL_ERROR", "Erreur interne.");
  }

  let logo = parseDataUrlImage(source.logoData);
  if (!logo && source.logoUrl) {
    try {
      logo = await deps.fetchImage(source.logoUrl);
    } catch (error) {
      log("warn", "branding_logo_fetch_failed", { error: safeErrorName(error) });
      logo = null;
    }
  }
  const signature = parseDataUrlImage(source.signatureImage);
  const stamp = parseDataUrlImage(source.stampImage);
  log("info", "branding_exported", { logo: Boolean(logo), signature: Boolean(signature), stamp: Boolean(stamp) });

  return Response.json(
    { requestId, companyName: source.companyName, logo, signature, stamp },
    { status: 200, headers: baseHeaders(requestId) },
  );
}
