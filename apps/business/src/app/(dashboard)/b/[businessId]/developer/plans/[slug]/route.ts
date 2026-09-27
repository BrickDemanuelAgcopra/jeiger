/**
 * A tier's OpenAPI document, relayed (P93c).
 *
 * `GET /developer/api-plans/:slug/openapi.json` is public and needs no
 * credential, but the API's address is internal to this deployment, so the
 * Plans tab links here. The slug is checked against the tier slug's own shape
 * before it is put in a path, and anything the API does not answer — no such
 * tier on sale, an outage — is one 404, since the document either exists for
 * that tier or it does not.
 */

import { planDocument } from '@/lib/server/developer';

const SLUG = /^[a-z][a-z0-9_]{1,40}$/u;

export async function GET(
  _request: Request,
  { params }: { readonly params: Promise<{ businessId: string; slug: string }> },
): Promise<Response> {
  const { slug } = await params;
  if (!SLUG.test(slug)) return new Response('Not found', { status: 404 });
  const document = await planDocument(slug);
  if (document === undefined) return new Response('Not found', { status: 404 });
  return Response.json(document, {
    headers: {
      'content-disposition': `attachment; filename="jeiger-${slug}-openapi.json"`,
      'cache-control': 'no-store',
    },
  });
}
