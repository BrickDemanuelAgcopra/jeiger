/**
 * `/biz/:slug/posts/:postId` — one post (P82b · `PAGE-1`).
 *
 * **This route is a contract with something that never imports it.** The
 * notification copy `business-page-copy.ts` seeds carries
 * `BUSINESS_POST_DEEP_LINK_TEMPLATE`, which is `businessPostPath` written as
 * Handlebars, and every follower who is told about a post is sent here. That is
 * why the path lives in `@jeiger/contracts` and why `seed-and-dto.test.ts`
 * holds the two spellings equal — a second spelling would break exactly one of
 * them, silently (PRD §12 q541 found sixty-eight rows in that state).
 *
 * ## A post that is not there is a sentence, not a 404
 *
 * A follower opening a link the morning after a promotion expired has done
 * nothing wrong, and `notFound()` would tell them the business does not exist.
 * The page renders the listing's shell — the layout above it has already loaded
 * it — and says the post has come down. The one case that *is* a 404 is a slug
 * naming no listing, which the layout's own loader already answers.
 *
 * `noindex`, because a post has an expiry: a search result pointing at a
 * seasonal notice from last winter is worse than no search result.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { BusinessPostCard } from '@/components/business/business-posts';
import { publishedPost } from '@/lib/server/business-page-content';
import { loadBusinessPage } from '@/lib/server/business-page';
import { cachedImages, drawableUnaskedAll } from '@/lib/server/media';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ slug: string; postId: string }>;
}): Promise<Metadata> {
  const { slug, postId } = await params;
  const [data, post, t] = await Promise.all([
    loadBusinessPage(slug),
    publishedPost(slug, postId),
    getTranslations('business'),
  ]);

  return {
    title: `${post?.title ?? t('tabs.posts')} · ${data.business.name}`,
    robots: { index: false, follow: true },
  };
}

export default async function BusinessPostPage({
  params,
}: {
  readonly params: Promise<{ slug: string; postId: string }>;
}): Promise<React.JSX.Element> {
  const { slug, postId } = await params;
  const [data, t, post] = await Promise.all([
    loadBusinessPage(slug),
    getTranslations('business.posts'),
    publishedPost(slug, postId),
  ]);

  // The same rule as the feed this post came from (q633).
  const images =
    post === null ? new Map() : drawableUnaskedAll(await cachedImages([...new Set(post.mediaIds)]));

  return (
    <section className="flex flex-col gap-4">
      {post === null ? (
        <p className="text-sm text-foreground-muted">{t('notFound')}</p>
      ) : (
        <BusinessPostCard
          post={post}
          slug={data.business.slug}
          photos={{ get: (mediaId) => images.get(mediaId) }}
          headingLevel="h1"
          linked={false}
        />
      )}

      <p className="text-sm">
        <Link href={`/biz/${data.business.slug}/posts`} className="underline underline-offset-4">
          {t('back')}
        </Link>
      </p>
    </section>
  );
}
