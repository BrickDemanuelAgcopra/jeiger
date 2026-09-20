/**
 * The Posts console (P82b · `PAGE-1`; feature map §25 row 2).
 *
 * ## One screen, an editor and a list
 *
 * `?post=<id>` fills the editor with a post already written; without it the
 * editor is blank. A query parameter rather than a modal, because it survives a
 * refresh, it is a link somebody can send, and the answer a Server Action
 * returns is not unmounted by a re-render it caused (the P52 rule).
 *
 * The id is checked against **the posts this listing actually has**, never
 * echoed back raw: an id from elsewhere fills nothing and the editor is blank,
 * which is what a stale link should do.
 *
 * ## `permission.marketing.manage`, and the media gap under it
 *
 * The API's posts routes ask that permission, so the node and this page do.
 * Worth knowing while reading it: the **media** owner contributor's
 * `canManage` is `permission.business.edit`, so a Marketing-only account can
 * write a post and cannot upload the photo it carries — PRD §12 q546, recorded
 * rather than papered over. The photo picker offers what the gallery already
 * has, which is the part that works for them.
 *
 * ## Nothing here is `@Requires`-gated
 *
 * §29's matrix sells no posts tier, so the gate is the permission plus the
 * `business_posts` flag (q545) — and with the flag off the API answers every
 * write `reason: 'flag'` and the public read is empty. The screen is drawn and
 * the write answers, which is the P81b rule.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { CUSTOM_CTA_ACTIONS, type BusinessPostStatus } from '@jeiger/contracts';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { PostEditor, PostRowActions } from '@/components/page/post-forms';
import { localFromInstant } from '@/lib/business-page-form';
import { can } from '@/lib/membership';
import { businessPath } from '@/lib/routes';
import { businessDetail } from '@/lib/server/business';
import { listPosts } from '@/lib/server/business-page';
import { gallery, toPhotoOptions } from '@/lib/server/media';
import { membership } from '@/lib/server/memberships';
import { products as listProducts } from '@/lib/server/products';

const MARKETING = 'permission.marketing.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('posts');
  return { title: t('title') };
}

export default async function PostsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query, t, tc] = await Promise.all([
    params,
    searchParams,
    getTranslations('posts'),
    getTranslations('pageUpgrades.ctaOptions'),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MARKETING)) return <PermissionRequired permission={MARKETING} />;

  const [posts, detail, photos, products] = await Promise.all([
    listPosts(businessId),
    businessDetail(businessId),
    gallery(businessId),
    listProducts(businessId),
  ]);

  const timezone = detail.ok ? (detail.data.timezone ?? 'UTC') : 'UTC';
  const options = photos.ok ? toPhotoOptions(photos.data) : [];
  const productOptions = products.ok
    ? products.data.items.map((product) => ({ id: product.id, name: product.name }))
    : [];

  const ctaOptions: Record<string, string> = {};
  for (const action of CUSTOM_CTA_ACTIONS) ctaOptions[action] = tc(action);

  const wanted = typeof query['post'] === 'string' ? query['post'] : undefined;
  const editing = posts.ok ? posts.data.items.find((post) => post.id === wanted) : undefined;

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      <Panel title={editing === undefined ? t('new') : t('editing')}>
        <PostEditor
          businessId={businessId}
          csrfField={<CsrfField />}
          photos={options}
          products={productOptions}
          {...(editing === undefined ? {} : { post: editing })}
          copy={{ ctaOptions, timezone }}
          localPublishAt={localFromInstant(editing?.publishAt ?? null, timezone)}
          localExpiresAt={localFromInstant(editing?.expiresAt ?? null, timezone)}
        />
        {editing === undefined ? null : (
          <p className="mt-3 text-sm">
            <Link
              href={businessPath(businessId, 'posts')}
              className="underline underline-offset-4"
            >
              {t('cancel')}
            </Link>
          </p>
        )}
      </Panel>

      <Panel title={t('list')}>
        {!posts.ok ? (
          <ReadNotice reason={posts.reason} />
        ) : posts.data.items.length === 0 ? (
          <EmptyNotice>{t('empty')}</EmptyNotice>
        ) : (
          <ul className="space-y-4">
            {posts.data.items.map((post) => (
              <li key={post.id} className="space-y-2 rounded-md border border-border p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="type-title-sm flex-1">{post.title}</h3>
                  <Badge tone={toneOf(post.status)}>{t(`statuses.${post.status}`)}</Badge>
                  {/* The review column is separate from the lifecycle one, and
                      shown only when it has something to say: with
                      `business.post_review_mode` at `auto` every post is
                      approved on arrival and a badge saying so is noise. */}
                  {post.reviewStatus === 'approved' ? null : (
                    <Badge tone={post.reviewStatus === 'rejected' ? 'danger' : 'warning'}>
                      {t(`reviews.${post.reviewStatus}`)}
                    </Badge>
                  )}
                </div>

                <p className="text-sm text-foreground-muted">{t(`kinds.${post.kind}`)}</p>

                {post.reviewNote === null ? null : (
                  <p className="text-sm">
                    <span className="text-foreground-muted">{t('reviewNote')}: </span>
                    {post.reviewNote}
                  </p>
                )}

                {post.promoteFollowers ? (
                  <p className="text-sm text-foreground-muted">
                    {post.promotedCount === null
                      ? t('reachPending')
                      : t('reach', { count: post.promotedCount })}
                  </p>
                ) : null}

                <div className="flex flex-wrap items-center gap-3">
                  {post.status === 'removed' ? null : (
                    <Link
                      href={`${businessPath(businessId, 'posts')}?post=${encodeURIComponent(post.id)}`}
                      className="text-sm underline underline-offset-4"
                    >
                      {t('editing')}
                    </Link>
                  )}
                  <PostRowActions businessId={businessId} csrfField={<CsrfField />} post={post} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}

function toneOf(status: BusinessPostStatus): 'success' | 'warning' | 'neutral' | 'danger' {
  if (status === 'published') return 'success';
  if (status === 'scheduled') return 'warning';
  if (status === 'removed') return 'danger';
  return 'neutral';
}
