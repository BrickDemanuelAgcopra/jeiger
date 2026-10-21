/**
 * `/groups` — browse and search groups (feature map §10 Consumer "Join,
 * browse"; §5 search over `group_index`).
 *
 * ## `group_index`, not a list route
 *
 * The directory is search, and search already knows which groups belong in it:
 * `group_index` holds approved **public** groups only, and a private group is
 * deleted from it rather than hidden in it (`groupVisibilityFor`'s
 * `indexable`). A second list route would need the same rule restated, so this
 * page is `GET /search?types=group` and nothing else — which is also why a
 * private group can never appear here, whatever this page does.
 *
 * Each result links to `/groups/:slug`, the same href `resultHref` gives a group
 * in the global search.
 *
 * ## The kit's surfaces (TASK-117s PR-3)
 *
 * Each result is a floating `glass` card and the search box is the kit's solid
 * `Input` with its search icon; the visually hidden `<label>` still names it,
 * so the accessible name and the `group-search` id are unchanged.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Button, Icon, Input, cardVariants, cn } from '@jeiger/ui';
import type { SearchQuery } from '@jeiger/contracts';

import { MY_DUES_PATH } from '@/lib/giving-view';
import { resultHref } from '@/lib/search-view';
import { search } from '@/lib/server/search';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('groups.browse');
  return { title: t('title') };
}

const PAGE_SIZE = 24;

export default async function GroupsPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ q?: string | string[] }>;
}): Promise<React.JSX.Element> {
  const [query, t, signedIn] = await Promise.all([
    searchParams,
    getTranslations('groups'),
    hasSessionCookie(),
  ]);

  const text = typeof query.q === 'string' ? query.q.trim().slice(0, 200) : '';
  const request: SearchQuery = {
    types: ['group'],
    limit: PAGE_SIZE,
    ...(text.length === 0 ? {} : { q: text }),
  };
  const results = await search({ query: request });

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className="type-h1">{t('browse.title')}</h1>
        <p className="type-body-sm text-foreground-muted">{t('browse.subtitle')}</p>
        {/* TASK-103c · `RSVP-5` — the groups this account pays dues to. */}
        {signedIn ? (
          <Button asChild variant="secondary" size="sm" className="self-start">
            <Link href={MY_DUES_PATH}>{t('browse.myDues')}</Link>
          </Button>
        ) : null}
      </header>

      <search className="max-w-xl">
        <form action="/groups" method="get" className="flex gap-2">
          <label htmlFor="group-search" className="sr-only">
            {t('browse.searchLabel')}
          </label>
          <Input
            id="group-search"
            name="q"
            type="search"
            defaultValue={text}
            maxLength={200}
            placeholder={t('browse.placeholder')}
            leading={<Icon name="search" className="size-4" />}
            containerClassName="flex-1"
          />
          <Button type="submit">{t('browse.search')}</Button>
        </form>
      </search>

      {results.items.length === 0 ? (
        <p className="text-sm text-foreground-muted">
          {text.length === 0 ? t('browse.empty') : t('browse.noMatches', { query: text })}
        </p>
      ) : (
        <ul
          aria-label={t('browse.resultsLabel')}
          className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
        >
          {results.items.map((result) => (
            <li
              key={result.id}
              className={cn(cardVariants({ variant: 'glass' }), 'flex flex-col gap-2 p-5')}
            >
              <Link
                href={resultHref(result)}
                className="type-title text-link underline-offset-4 hover:underline"
              >
                {result.name}
              </Link>
              {result.description === null ? null : (
                <p className="line-clamp-3 text-sm text-foreground-muted">{result.description}</p>
              )}
              {result.group === undefined ? null : (
                <p className="text-xs text-foreground-subtle">
                  {t('memberCount', { count: result.group.memberCount })}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
