import { handleBrandingRequest } from "@/server/digital-products/branding-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Signed server-to-server export of the logo, signature and stamp, used once
 * by the shop to seed its "Quittance de paiement" PDF. Contract:
 * docs/DIGITAL_LICENCE_API.md ("Branding export").
 */
export async function POST(request: Request) {
  return handleBrandingRequest(request);
}

function methodNotAllowed() {
  return Response.json(
    { error: { code: "METHOD_NOT_ALLOWED", message: "Méthode non autorisée.", retryable: false } },
    { status: 405, headers: { Allow: "POST", "Cache-Control": "no-store" } },
  );
}

export const GET = methodNotAllowed;
export const PUT = methodNotAllowed;
export const PATCH = methodNotAllowed;
export const DELETE = methodNotAllowed;
