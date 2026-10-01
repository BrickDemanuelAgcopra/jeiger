/**
 * A tier's OpenAPI document for a Pro Network's Plans tab (P100i), relayed as
 * a listing's is (`planDocumentResponse`): the document is public, and the
 * API's address is internal to this deployment.
 */

import { planDocumentResponse } from '@/lib/server/developer';

export async function GET(
  _request: Request,
  { params }: { readonly params: Promise<{ networkId: string; slug: string }> },
): Promise<Response> {
  const { slug } = await params;
  return planDocumentResponse(slug);
}
