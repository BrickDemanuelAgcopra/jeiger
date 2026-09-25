/**
 * `/talk` — the Talk forum's board (`SOC-4`, feature map §19 "Talk forum
 * (categories/cities, threads, replies, report)"; P88e over P88b's API).
 *
 * ## Public, and server-rendered
 *
 * Every read is `@Public()` and a board is what a forum is read for, so the
 * first page is in the HTML and `/talk` is a public prefix in `lib/routes.ts`.
 * The filters are a plain `GET` form: a filtered board is a link, and it works
 * with no JavaScript at all.
 *
 * ## Switched off is not empty
 *
 * `talk_forum` stops **new threads and replies only** (ADR-113): the board,
 * editing, withdrawing and reporting carry on. So the flag decides whether the
 * "Start a thread" link is drawn — through `forumComposerState` over
 * `GET /forum/rules` for the chosen city — and never whether the board is.
 * With no city chosen the rules are asked for no city, which is "closed" when
 * the flag is targeted at countries: nobody can post to no city, and the link
 * then asks the reader to choose one.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, Button } from '@jeiger/ui';
import {
  FORUM_BOARD_PATH,
  FORUM_SORTS,
  forumComposerState,
  forumThreadPath,
  type ForumThread,
} from '@jeiger/contracts';

import {
  boardHref,
  boardParamsOf,
  categoryOptionLabel,
  categoryOptions,
  forumOutcomeOf,
  newThreadHref,
} from '@/lib/forum-view';
import {
  FORUM_BOARD_PAGE_SIZE,
  forumBoard,
  forumCategoryGroups,
  forumCities,
  forumRules,
} from '@/lib/server/forum';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('talk');
  return { title: t('title') };
}

const FIELD = 'rounded-md border border-border bg-surface p-2 text-sm';

export default async function TalkBoardPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const query = await searchParams;
  const params = boardParamsOf(query);
  const outcome = forumOutcomeOf(query['done']);

  const [t, locale, { cities, total: cityTotal }, groups, page] = await Promise.all([
    getTranslations('talk'),
    getLocale(),
    forumCities(),
    forumCategoryGroups(),
    forumBoard(params),
  ]);

  // Rules for the chosen city only when it is one the picker knows: an
  // unknown id would be a 404 from the rules read and a composer state for
  // nowhere.
  const city = cities.find((entry) => entry.id === params.cityId);
  const rules = await forumRules(city?.id);
  const composer = rules === null ? 'closed' : forumComposerState(rules);

  const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
  const lastPage = page.total <= params.offset + FORUM_BOARD_PAGE_SIZE;

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className="type-h1">{t('title')}</h1>
        <p className="text-foreground-muted">{t('subtitle')}</p>
      </header>

      {outcome === 'withdrawn' ? (
        <output
          data-testid="talk-withdrawn"
          className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
        >
          {t('outcome.withdrawn')}
        </output>
      ) : null}

      <form
        method="get"
        action={FORUM_BOARD_PATH}
        aria-label={t('filters.label')}
        className="flex flex-wrap items-end gap-3"
      >
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{t('filters.city')}</span>
          <select name="city" defaultValue={city?.id ?? ''} className={FIELD}>
            <option value="">{t('filters.everyCity')}</option>
            {cities.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{t('filters.category')}</span>
          <select name="category" defaultValue={params.categoryId ?? ''} className={FIELD}>
            <option value="">{t('filters.everyCategory')}</option>
            {groups.map((group) => (
              <optgroup key={group.kind} label={t(`kinds.${group.kind}`)}>
                {categoryOptions(group.categories).map((option) => (
                  <option key={option.id} value={option.id}>
                    {categoryOptionLabel(option)}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{t('filters.sort')}</span>
          <select name="sort" defaultValue={page.sort} className={FIELD}>
            {FORUM_SORTS.map((sort) => (
              <option key={sort} value={sort}>
                {t(`sort.${sort}`)}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          className="rounded-md border border-border px-3 py-2 text-sm font-medium"
        >
          {t('filters.apply')}
        </button>
      </form>
      {cityTotal > cities.length ? (
        <p className="text-xs text-foreground-subtle">
          {t('filters.citiesTruncated', { shown: cities.length, total: cityTotal })}
        </p>
      ) : null}

      <section aria-labelledby="talk-start" className="flex flex-col gap-1">
        <h2 id="talk-start" className="sr-only">
          {t('start.heading')}
        </h2>
        {composer === 'post' ? (
          <Button asChild className="self-start">
            <Link
              href={newThreadHref({ cityId: city?.id, categoryId: params.categoryId }) as Route}
              data-testid="talk-start"
            >
              {t('start.link')}
            </Link>
          </Button>
        ) : composer === 'signIn' ? (
          <p className="text-sm text-foreground-muted" data-testid="talk-sign-in">
            {t('start.signIn')}{' '}
            <Link
              href={`/login?next=${encodeURIComponent(boardHref(params))}` as Route}
              className="underline underline-offset-4"
            >
              {t('signIn')}
            </Link>
          </p>
        ) : (
          <p className="text-sm text-foreground-muted" data-testid="talk-closed">
            {city === undefined ? t('start.closedNoCity') : t('start.closed')}
          </p>
        )}
      </section>

      <section aria-labelledby="talk-threads" className="flex flex-col gap-3">
        <h2 id="talk-threads" className="type-h3 text-base">
          {t('threadCount', { count: page.total })}
        </h2>

        {page.items.length === 0 ? (
          <p className="text-sm text-foreground-muted" data-testid="talk-empty">
            {t('empty')}
          </p>
        ) : (
          <ol className="flex flex-col divide-y divide-border" data-testid="talk-threads">
            {page.items.map((thread) => (
              <li key={thread.id} className="py-3">
                <ThreadRow thread={thread} dates={dates} />
              </li>
            ))}
          </ol>
        )}

        <nav aria-label={t('pages')} className="flex justify-between gap-2 text-sm">
          {params.offset > 0 ? (
            <Link
              href={
                boardHref({
                  ...params,
                  offset: Math.max(0, params.offset - FORUM_BOARD_PAGE_SIZE),
                }) as Route
              }
              className="underline underline-offset-4"
            >
              {t('previousPage')}
            </Link>
          ) : (
            <span />
          )}
          {lastPage ? null : (
            <Link
              href={
                boardHref({ ...params, offset: params.offset + FORUM_BOARD_PAGE_SIZE }) as Route
              }
              className="underline underline-offset-4"
            >
              {t('nextPage')}
            </Link>
          )}
        </nav>
      </section>
    </div>
  );
}

async function ThreadRow({
  thread,
  dates,
}: {
  readonly thread: ForumThread;
  readonly dates: Intl.DateTimeFormat;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('talk');
  const published = thread.status === 'published';
  return (
    <article className="flex flex-col gap-1" data-testid="talk-thread-row">
      <div className="flex flex-wrap items-center gap-2">
        <Link
          href={forumThreadPath(thread.id) as Route}
          className={
            published
              ? 'font-medium underline-offset-4 hover:underline'
              : 'text-foreground-muted italic underline-offset-4 hover:underline'
          }
        >
          {thread.title ?? t(`tombstone.${thread.status === 'removed' ? 'removed' : 'deleted'}`)}
        </Link>
        {thread.locked ? (
          <Badge size="sm" tone="neutral">
            {t('locked')}
          </Badge>
        ) : null}
      </div>
      <p className="text-xs text-foreground-muted">
        {[
          thread.city?.name ?? t('placeUnknown'),
          thread.category?.name ?? t('placeUnknown'),
          published ? (thread.author?.displayName ?? t('unnamed')) : null,
          t('replies', { count: thread.replyCount }),
          t('lastActivity', { date: dates.format(new Date(thread.lastActivityAt)) }),
        ]
          .filter((part): part is string => part !== null)
          .join(' · ')}
      </p>
    </article>
  );
}
