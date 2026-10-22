/**
 * `/groups/:slug/discussions` — the board (`GRP-4`, feature map §10
 * "Participate").
 *
 * Readable by whoever may see the group's discussions — a private group hiding
 * them shows the notice instead — and written in by members and organizers of
 * an approved group. The composer is drawn for exactly those two states; the
 * API refuses anybody else on its own (`DiscussionService`), and a page that
 * drew a box somebody could not use would be asking them to find that out.
 *
 * Sorting is §10's Super Admin "sorting": `group.discussion_default_sort` when
 * no `?sort=` is given, and the board says which one it used.
 */

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';
import { DISCUSSION_SORTS, DiscussionSortSchema } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { DiscussionComposer } from '@/components/groups/discussion-forms';
import { HiddenSection } from '@/components/groups/group-tabs';
import { groupTabHref, isHidden, joinStateOf, mayTakePart } from '@/lib/group-view';
import { csrfToken } from '@/lib/server/csrf';
import { discussionBoard, loadGroupPage } from '@/lib/server/groups';
import { hasSessionCookie } from '@/lib/server/session';

export default async function GroupDiscussionsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ slug: string }>;
  readonly searchParams: Promise<{ sort?: string | string[] }>;
}): Promise<React.JSX.Element> {
  const [{ slug }, query, t, signedIn, csrf, locale] = await Promise.all([
    params,
    searchParams,
    getTranslations('groups'),
    hasSessionCookie(),
    csrfToken(),
    getLocale(),
  ]);

  const page = await loadGroupPage(slug);
  if (page === null) notFound();
  const { group, viewer } = page;

  if (isHidden(group, 'discussions')) {
    return <HiddenSection>{t('hidden.discussions')}</HiddenSection>;
  }

  const requested = DiscussionSortSchema.safeParse(query.sort);
  const board = await discussionBoard(group.id, requested.success ? { sort: requested.data } : {});
  if (board === null) return <HiddenSection>{t('hidden.discussions')}</HiddenSection>;

  const state = joinStateOf(group, viewer, signedIn);
  const base = groupTabHref(group.slug, 'discussions');
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });

  return (
    <section aria-labelledby="discussions-heading" className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="discussions-heading" className="type-h3">
          {t('discussions.heading', { count: board.total })}
        </h2>
        <nav aria-label={t('discussions.sortLabel')} className="flex flex-wrap gap-3 text-sm">
          {DISCUSSION_SORTS.map((sort) => (
            <Link
              key={sort}
              href={`${base}?sort=${sort}`}
              aria-current={board.sort === sort ? 'page' : undefined}
              className="underline-offset-4 hover:underline aria-[current=page]:font-semibold"
            >
              {t(`discussions.sort.${sort}`)}
            </Link>
          ))}
        </nav>
      </div>

      {mayTakePart(state) ? (
        <DiscussionComposer csrf={csrf} groupId={group.id} slug={group.slug} />
      ) : (
        <p className="text-sm text-foreground-muted">
          {signedIn ? t('discussions.membersOnly') : t('discussions.signInToTakePart')}
        </p>
      )}

      {board.items.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('discussions.none')}</p>
      ) : (
        <ul className={glassPanel('flex flex-col divide-y divide-border px-4')}>
          {board.items.map((item) => (
            <li key={item.id} className="flex flex-col gap-1 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href={`${base}/${item.id}`}
                  className="type-title text-link underline-offset-4 hover:underline"
                >
                  {item.title ?? t('discussions.removed')}
                </Link>
                {item.locked ? (
                  <Badge size="sm" tone="neutral">
                    {t('discussions.locked')}
                  </Badge>
                ) : null}
              </div>
              <p className="text-sm text-foreground-muted">
                {t('discussions.byline', {
                  name: item.author?.displayName ?? t('members.unnamed'),
                  date: dates.format(new Date(item.lastActivityAt)),
                  replies: item.replyCount,
                  likes: item.likeCount,
                })}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
