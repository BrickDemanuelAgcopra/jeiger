import 'server-only';

/**
 * `generateMetadata` from what an editor wrote (P90b · `CMS-1`; §35 row 3,
 * "SEO metadata").
 *
 * One conversion for the three sources — a page's own `seo` fields, a legal
 * document's, and an SEO entry for a path no page owns — so each route's
 * metadata is a one-liner and they cannot disagree about what `noindex` means.
 *
 * A social-card image is a `cms` media id resolved like any other, and one the
 * Private Detector covered is left out rather than put on every share card.
 */

import type { Metadata } from 'next';

import { cmsLocale, cmsSeo } from '@/lib/server/cms';
import { cachedImage, drawableUnasked } from '@/lib/server/media';

export interface CmsMetadataInput {
  /** The document's own title; the SEO title wins when an editor wrote one. */
  readonly title: string;
  readonly seoTitle?: string | null;
  readonly description: string | null;
  readonly noindex?: boolean;
  readonly ogMediaId?: string | null;
}

export async function cmsMetadata(input: CmsMetadataInput): Promise<Metadata> {
  const title = input.seoTitle ?? input.title;
  const image =
    input.ogMediaId === undefined || input.ogMediaId === null
      ? undefined
      : drawableUnasked(await cachedImage(input.ogMediaId));

  return {
    title,
    ...(input.description === null ? {} : { description: input.description }),
    ...(input.noindex === true ? { robots: { index: false, follow: true } } : {}),
    openGraph: {
      title,
      ...(input.description === null ? {} : { description: input.description }),
      ...(image === undefined
        ? {}
        : { images: [{ url: image.url, width: image.width, height: image.height }] }),
    },
  };
}

/**
 * The metadata an editor wrote for a path no page owns (`GET /cms/seo`), or
 * nothing — the layout's defaults then stand. Read through a cached scope
 * tagged `cms:seo`, and never an error page: a failed read is no metadata.
 */
export async function cmsPathMetadata(path: string): Promise<Metadata> {
  const seo = await cmsSeo(path, await cmsLocale());
  if (seo === null) return {};
  return cmsMetadata({
    title: seo.title,
    description: seo.description,
    noindex: seo.noindex,
    ogMediaId: seo.ogMediaId,
  });
}
