import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  loadLicenceApiConfig,
  LICENCE_BRANDING_API_PATH,
  LICENCE_STOCK_API_PATH,
} from "@/server/digital-products/api-config";
import {
  handleBrandingRequest,
  MAX_BRANDING_IMAGE_BYTES,
  parseDataUrlImage,
  type BrandingDeps,
} from "@/server/digital-products/branding-api";
import { computeSignature, sha256Hex } from "@/server/integrations/prestashop/signature";

const KEY_ID = "ts-licences-2026";
const SECRET = "licence-secret-0123456789abcdef0123456789";
const TENANT = "tenant-1";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const dataUrl = (mime: string, bytes: Buffer) => `data:${mime};base64,${bytes.toString("base64")}`;

function signed(body: unknown, options: { signedPath?: string; secret?: string; nonce?: string } = {}) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = options.nonce ?? randomBytes(16).toString("hex");
  const idempotencyKey = `branding-${nonce}`;
  const signature = computeSignature(options.secret ?? SECRET, {
    method: "POST",
    path: options.signedPath ?? LICENCE_BRANDING_API_PATH,
    timestamp,
    nonce,
    idempotencyKey,
    bodySha256Hex: sha256Hex(raw),
    scheme: "DPLIC1",
  });
  return new Request(`https://invoices.example.com${LICENCE_BRANDING_API_PATH}`, {
    method: "POST",
    body: raw,
    headers: {
      "content-type": "application/json",
      "x-signature-key-id": KEY_ID,
      "x-signature-timestamp": timestamp,
      "x-signature-nonce": nonce,
      "idempotency-key": idempotencyKey,
      "x-signature": signature,
      "x-real-ip": "203.0.113.12",
    },
  });
}

function makeDeps(overrides: Partial<BrandingDeps> = {}) {
  const seen = new Set<string>();
  const loadBranding = vi.fn<BrandingDeps["loadBranding"]>(async () => ({
    companyName: "Techno Smart",
    logoData: dataUrl("image/png", PNG),
    logoUrl: null,
    signatureImage: dataUrl("image/jpg", JPEG),
    stampImage: null,
  }));
  const fetchImage = vi.fn<BrandingDeps["fetchImage"]>(async () => ({ mime: "image/png", data: PNG.toString("base64") }));
  const deps: Partial<BrandingDeps> = {
    loadConfig: () =>
      loadLicenceApiConfig({
        DIGITAL_LICENCE_TENANT_ID: TENANT,
        DIGITAL_LICENCE_API_KEYS: `${KEY_ID}:${SECRET}`,
        NODE_ENV: "production",
      }),
    nonces: {
      registerNonce: async (keyId, nonce) => {
        const key = `${keyId}|${nonce}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      },
      countRecentRequests: async () => 1,
      purgeExpiredNonces: async () => {},
    },
    loadBranding,
    fetchImage,
    log: () => {},
    random: () => 1,
    ...overrides,
  };
  return { deps, loadBranding, fetchImage };
}

describe("branding export API", () => {
  it("returns the tenant's logo, signature and stamp as verified base64 images", async () => {
    const { deps, loadBranding, fetchImage } = makeDeps();
    const response = await handleBrandingRequest(signed({ schemaVersion: 1 }), deps);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const json = await response.json();
    expect(json.companyName).toBe("Techno Smart");
    expect(json.logo).toEqual({ mime: "image/png", data: PNG.toString("base64") });
    expect(json.signature).toEqual({ mime: "image/jpeg", data: JPEG.toString("base64") });
    expect(json.stamp).toBeNull();
    expect(loadBranding).toHaveBeenCalledWith(TENANT);
    expect(fetchImage).not.toHaveBeenCalled();
  });

  it("falls back to the logo URL only when no inline logo is stored", async () => {
    const { deps, fetchImage } = makeDeps({
      loadBranding: async () => ({ companyName: null, logoData: null, logoUrl: "https://cdn.example.com/logo.png", signatureImage: null, stampImage: null }),
    });
    const json = await (await handleBrandingRequest(signed({ schemaVersion: 1 }), deps)).json();
    expect(fetchImage).toHaveBeenCalledWith("https://cdn.example.com/logo.png");
    expect(json.logo?.mime).toBe("image/png");

    const failing = makeDeps({
      loadBranding: async () => ({ companyName: null, logoData: null, logoUrl: "https://cdn.example.com/logo.png", signatureImage: null, stampImage: null }),
      fetchImage: async () => {
        throw new Error("timeout");
      },
    });
    const response = await handleBrandingRequest(signed({ schemaVersion: 1 }), failing.deps);
    expect(response.status).toBe(200);
    expect((await response.json()).logo).toBeNull();
  });

  it("never forwards something that is not really an image", () => {
    expect(parseDataUrlImage(dataUrl("image/png", Buffer.from("<svg onload=alert(1)>")))).toBeNull();
    expect(parseDataUrlImage(dataUrl("image/svg+xml", PNG))).toBeNull();
    expect(parseDataUrlImage(dataUrl("image/png", JPEG))?.mime).toBe("image/jpeg"); // sniffed, not declared
    expect(parseDataUrlImage(dataUrl("image/png", Buffer.concat([PNG, Buffer.alloc(MAX_BRANDING_IMAGE_BYTES)])))).toBeNull();
    expect(parseDataUrlImage("https://example.com/a.png")).toBeNull();
    expect(parseDataUrlImage(null)).toBeNull();
  });

  it("rejects unsigned, forged, cross-endpoint and replayed requests", async () => {
    const { deps, loadBranding } = makeDeps();
    const unsigned = new Request(`https://invoices.example.com${LICENCE_BRANDING_API_PATH}`, {
      method: "POST",
      body: JSON.stringify({ schemaVersion: 1 }),
      headers: { "content-type": "application/json" },
    });
    expect((await handleBrandingRequest(unsigned, deps)).status).toBe(401);
    expect((await handleBrandingRequest(signed({ schemaVersion: 1 }, { secret: "wrong-secret-0123456789abcdef0123456789" }), deps)).status).toBe(401);
    expect((await handleBrandingRequest(signed({ schemaVersion: 1 }, { signedPath: LICENCE_STOCK_API_PATH }), deps)).status).toBe(401);
    const nonce = "fedcba9876543210fedcba9876543210";
    expect((await handleBrandingRequest(signed({ schemaVersion: 1 }, { nonce }), deps)).status).toBe(200);
    expect((await handleBrandingRequest(signed({ schemaVersion: 1 }, { nonce }), deps)).status).toBe(401);
    expect(loadBranding).toHaveBeenCalledTimes(1);
  });

  it("validates the payload and hides internal errors", async () => {
    const { deps, loadBranding } = makeDeps();
    expect((await handleBrandingRequest(signed({ schemaVersion: 2 }), deps)).status).toBe(422);
    expect((await handleBrandingRequest(signed({ schemaVersion: 1, extra: true }), deps)).status).toBe(422);
    expect((await handleBrandingRequest(signed("{nope"), deps)).status).toBe(400);
    expect(loadBranding).not.toHaveBeenCalled();

    const failing = makeDeps({ loadBranding: async () => { throw new Error("db down secret"); } });
    const response = await handleBrandingRequest(signed({ schemaVersion: 1 }), failing.deps);
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("secret");
  });
});
