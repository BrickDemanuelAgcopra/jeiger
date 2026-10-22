/**
 * `/p/:slug` — one CMS page: a landing page, the FAQ, help, about, careers,
 * a blog post or contact (P90b · `CMS-1`; feature map §35 row 2).
 *
 * `/p/*` because it is the path the iOS association already claims and no
 * other feature uses (PRD §12 q734 records what the app does with it).
 *
 * The read is `"use cache"`d and tagged `cms:page:<slug>`, so a publish is on
 * this page as soon as the API's push reaches the pod — `POST /api/revalidate`
 * — and within the cache's `hours` lifetime on a deployment with no push.
 *
 * A page that is not live is `notFound()`: an unpublished page is one an
 * editor took down, and saying "this page used to exist" would be publishing
 * that fact. Under `cacheComponents` that arrives after a streamed 200, so
 * `generateMetadata` marks it `noindex` too (the business page's reasoning).
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter } from 'next-intl/server';

import { CmsBlocks } from '@/components/cms/cms-blocks';
import { cmsMetadata } from '@/lib/server/cms-metadata';
import { cmsLocale, cmsPage } from '@/lib/server/cms';
import { glassPanel } from '@/lib/glass';

interface PageProps {
  readonly params: Promise<{ slug: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const page = await cmsPage(slug, await cmsLocale());
  if (page === null) return { robots: { index: false, follow: false } };
  return cmsMetadata({
    title: page.title,
    seoTitle: page.seo.title,
    description: page.seo.description ?? page.summary,
    noindex: page.noindex,
    ogMediaId: page.ogMediaId,
  });
}

export default async function CmsPage({ params }: PageProps): Promise<React.JSX.Element> {
  const { slug } = await params;
  const [page, format] = await Promise.all([cmsPage(slug, await cmsLocale()), getFormatter()]);
  if (page === null) notFound();

  return (
    <article
      className={glassPanel('mx-auto flex max-w-3xl flex-col gap-6 p-6 sm:p-8')}
      data-cms-page={page.slug}
    >
      <header className="flex flex-col gap-2">
        <h1 className="type-h1">{page.title}</h1>
        {page.summary === null ? null : (
          <p className="text-lg text-foreground-muted">{page.summary}</p>
        )}
        {page.kind === 'blog' ? (
          <p className="text-sm text-foreground-muted">
            <time dateTime={page.publishedAt}>
              {format.dateTime(new Date(page.publishedAt), { dateStyle: 'long' })}
            </time>
          </p>
        ) : null}
      </header>
      <CmsBlocks blocks={page.blocks} />
    </article>
  );
}
