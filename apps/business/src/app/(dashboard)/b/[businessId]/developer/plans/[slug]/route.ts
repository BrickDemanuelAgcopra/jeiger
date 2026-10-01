/**
 * A tier's OpenAPI document, relayed (P93c).
 *
 * `GET /developer/api-plans/:slug/openapi.json` is public and needs no
 * credential, but the API's address is internal to this deployment, so the
 * Plans tab links here. The slug is checked against the tier slug's own shape
 * before it is put in a path (`planDocumentResponse`, shared with a Pro
 * Network's Plans tab).
 */

import { planDocumentResponse } from '@/lib/server/developer';

export async function GET(
  _request: Request,
  { params }: { readonly params: Promise<{ businessId: string; slug: string }> },
): Promise<Response> {
  const { slug } = await params;
  return planDocumentResponse(slug);
}
