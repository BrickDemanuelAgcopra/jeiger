/**
 * `/biz/:slug/posts` — what a business has published on its own page
 * (P82b · `PAGE-1`; feature map §25 row 2).
 *
 * Live posts only, newest first, and nothing about review or reach: that is
 * `PublicBusinessPostSchema`'s whole job, and a visitor has no business knowing
 * that a moderator looked at this or how many inboxes it reached.
 *
 * The tab only appears when there is something behind it, so reaching this page
 * with no posts means a listing that had one when the strip was drawn and lost
 * it since — worth a sentence rather than a blank panel.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { BusinessPostCard } from '@/components/business/business-posts';
import { publishedPosts } from '@/lib/server/business-page-content';
import { loadBusinessPage } from '@/lib/server/business-page';
import { cachedImages, drawableUnaskedAll } from '@/lib/server/media';
import { glassPanel } from '@/lib/glass';

/** One screenful. `business.posts_max_live` defaults to 50. */
const PAGE_SIZE = 20;

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const [data, t] = await Promise.all([loadBusinessPage(slug), getTranslations('business')]);
  return { title: `${t('tabs.posts')} · ${data.business.name}` };
}

export default async function BusinessPostsPage({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<React.JSX.Element> {
  const { slug } = await params;
  const [data, t, page] = await Promise.all([
    loadBusinessPage(slug),
    getTranslations('business.posts'),
    publishedPosts(slug, { limit: PAGE_SIZE }),
  ]);

  const posts = page?.items ?? [];

  /*
   * Every photo of every post in one pass, so a list of twenty posts is one
   * round of `"use cache"` reads rather than twenty sequential ones. The ids
   * are de-duplicated because a business that reuses a photo across posts is
   * the ordinary case.
   */
  // §25's posts are a feed of cards; a covered photograph is not drawn (q633).
  const images = drawableUnaskedAll(
    await cachedImages([...new Set(posts.flatMap((post) => post.mediaIds))]),
  );

  return (
    <section className="flex flex-col gap-4" aria-label={t('title')}>
      {posts.length === 0 ? (
        <p className={glassPanel('text-sm text-foreground-muted p-4')}>{t('empty')}</p>
      ) : (
        posts.map((post) => (
          <BusinessPostCard
            key={post.id}
            post={post}
            slug={data.business.slug}
            photos={{ get: (mediaId) => images.get(mediaId) }}
          />
        ))
      )}
    </section>
  );
}
