/**
 * A business's posts as a visitor reads them (P82b · `PAGE-1`; feature map §25
 * row 2's "Read" column).
 *
 * Server components: every field is on the payload the page already fetched and
 * none of it changes without a navigation.
 *
 * ## The photos are resolved by the caller
 *
 * A post carries `mediaIds`, not variants, so the page resolves them through
 * `cachedImages` — one `"use cache"` read per photo, shared across the list and
 * the single-post page — and hands this component a map. A component that
 * fetched per post would make a page of twenty posts twenty waterfalls.
 *
 * ## A post's button is the listing's button, reworded
 *
 * `cta` is `{ action, label }` over the closed `BUSINESS_ACTIONS` set and never
 * a URL (PRD §12 q503). Rendering it as a real control here would mean a second
 * copy of `resolveBusinessActions` deciding whether this listing can offer it,
 * so the post shows the wording as a **label** and the action row above the
 * tabs is where the button lives. One decision, one place.
 */

import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import type { PublicBusinessPost } from '@jeiger/contracts';
import { Badge } from '@jeiger/ui';

import type { ResolvedImage } from '@/lib/server/media';
import { glassPanel } from '@/lib/glass';

export interface PostPhotos {
  readonly get: (mediaId: string) => ResolvedImage | undefined;
}

export async function BusinessPostCard({
  post,
  slug,
  photos,
  headingLevel = 'h2',
  linked = true,
}: {
  readonly post: PublicBusinessPost;
  readonly slug: string;
  readonly photos: PostPhotos;
  readonly headingLevel?: 'h1' | 'h2';
  /** A list links each card to its own page; that page does not link to itself. */
  readonly linked?: boolean;
}): Promise<React.JSX.Element> {
  const [t, format] = await Promise.all([getTranslations('business.posts'), getFormatter()]);
  const Heading = headingLevel;

  const images = post.mediaIds
    .map((id) => photos.get(id))
    .filter((image): image is ResolvedImage => image !== undefined);

  return (
    <article className={glassPanel('flex flex-col gap-3 p-4')}>
      <div className="flex flex-wrap items-center gap-2">
        <Heading className="type-h3 flex-1">
          {linked ? (
            <Link
              href={`/biz/${slug}/posts/${post.id}`}
              className="underline-offset-4 hover:underline"
            >
              {post.title}
            </Link>
          ) : (
            post.title
          )}
        </Heading>
        <Badge tone="neutral" size="sm">
          {t(`kinds.${post.kind}`)}
        </Badge>
      </div>

      {post.body === null ? null : <p className="text-sm whitespace-pre-wrap">{post.body}</p>}

      {images.length === 0 ? null : (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {images.map((image, index) => (
            <li key={post.mediaIds[index]}>
              {/* eslint-disable-next-line @next/next/no-img-element -- the media
                  CDN origin is an operator's `remotePatterns` decision, and a
                  photo on a host nobody allow-listed should not show rather
                  than fail the render. The listing header makes the same call. */}
              <img
                src={image.url}
                srcSet={image.srcSet}
                sizes="(min-width: 640px) 240px, 45vw"
                alt=""
                width={image.width}
                height={image.height}
                loading="lazy"
                decoding="async"
                className="w-full rounded-md object-cover"
              />
            </li>
          ))}
        </ul>
      )}

      {post.cta === null ? null : <p className="text-sm font-medium">{post.cta.label}</p>}

      <p className="text-xs text-foreground-subtle">
        {post.publishedAt === null
          ? null
          : `${t('posted')} ${format.dateTime(new Date(post.publishedAt), { dateStyle: 'long' })}`}
        {post.expiresAt === null
          ? null
          : ` · ${t('until')} ${format.dateTime(new Date(post.expiresAt), { dateStyle: 'long' })}`}
      </p>
    </article>
  );
}
