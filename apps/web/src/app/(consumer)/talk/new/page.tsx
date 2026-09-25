/**
 * `/talk/new?city=&category=` — start a thread (`SOC-4`, feature map §19
 * "Post"; P88e).
 *
 * ## The city first, then the form
 *
 * Everything a composer may not set is **per city**: whether `talk_forum` is
 * on there (`open`), and the `forum.limits` lengths, which are a region-scoped
 * config row. So the page asks for the city before it draws a form, reads
 * `GET /forum/rules?cityId=` for that city, and draws the form only when the
 * answer is `post` (`forumComposerState`). A form built for "some city" would
 * carry lengths from nowhere and could be refused by the flag for the city
 * the reader then picked.
 *
 * ## Public, like the board
 *
 * Under the `/talk` prefix, so a signed-out reader lands here rather than on
 * `/login`, and is told what signing in is for (the Q&A composer's
 * arrangement).
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { forumComposerState } from '@jeiger/contracts';

import { ThreadComposer } from '@/components/forum/forum-forms';
import { boardHref, boardParamsOf, categoryOptions, newThreadHref } from '@/lib/forum-view';
import { csrfToken } from '@/lib/server/csrf';
import { forumCategoryGroups, forumCities, forumRules } from '@/lib/server/forum';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('talk.new');
  return { title: t('title') };
}

const FIELD = 'rounded-md border border-border bg-surface p-2 text-sm';

export default async function NewThreadPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = boardParamsOf(await searchParams);
  const [t, { cities }, groups] = await Promise.all([
    getTranslations('talk'),
    forumCities(),
    forumCategoryGroups(),
  ]);
  const city = cities.find((entry) => entry.id === params.cityId);

  return (
    <div className="flex flex-col gap-6">
      <Link
        href={boardHref({ cityId: city?.id, categoryId: params.categoryId }) as Route}
        className="text-sm underline underline-offset-4"
      >
        {t('backToBoard')}
      </Link>
      <h1 className="type-h1">{t('new.title')}</h1>

      {city === undefined ? (
        cities.length === 0 ? (
          <p className="text-sm text-foreground-muted" data-testid="talk-no-cities">
            {t('new.noCities')}
          </p>
        ) : (
          <form
            method="get"
            aria-label={t('new.cityForm')}
            className="flex flex-wrap items-end gap-3"
          >
            {params.categoryId === undefined ? null : (
              <input type="hidden" name="category" value={params.categoryId} />
            )}
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">{t('new.city')}</span>
              <select name="city" required defaultValue="" className={FIELD}>
                <option value="" disabled>
                  {t('new.chooseCity')}
                </option>
                {cities.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="submit"
              className="rounded-md border border-border px-3 py-2 text-sm font-medium"
            >
              {t('new.continue')}
            </button>
          </form>
        )
      ) : (
        <CityComposer
          cityId={city.id}
          cityName={city.name}
          categoryId={params.categoryId}
          groups={groups.map((group) => ({
            kind: group.kind,
            label: t(`kinds.${group.kind}`),
            options: categoryOptions(group.categories),
          }))}
        />
      )}
    </div>
  );
}

async function CityComposer({
  cityId,
  cityName,
  categoryId,
  groups,
}: {
  readonly cityId: string;
  readonly cityName: string;
  readonly categoryId: string | undefined;
  readonly groups: Parameters<typeof ThreadComposer>[0]['categoryGroups'];
}): Promise<React.JSX.Element> {
  const [t, rules, csrf] = await Promise.all([
    getTranslations('talk'),
    forumRules(cityId),
    csrfToken(),
  ]);
  const state = rules === null ? 'closed' : forumComposerState(rules);
  const here = newThreadHref({ cityId, categoryId });

  return (
    <section aria-labelledby="talk-new-city" className="flex flex-col gap-4">
      <p id="talk-new-city" className="text-sm">
        {t('new.inCity', { city: cityName })}{' '}
        <Link
          href={newThreadHref({ categoryId }) as Route}
          className="underline underline-offset-4"
        >
          {t('new.changeCity')}
        </Link>
      </p>

      {rules !== null && state === 'post' ? (
        groups.length === 0 ? (
          <p className="text-sm text-foreground-muted" data-testid="talk-no-categories">
            {t('new.noCategories')}
          </p>
        ) : (
          <ThreadComposer
            csrf={csrf}
            cityId={cityId}
            categoryGroups={groups}
            categoryId={categoryId}
            titleMax={rules.titleMax}
            bodyMax={rules.bodyMax}
          />
        )
      ) : state === 'signIn' ? (
        <p className="text-sm text-foreground-muted" data-testid="talk-sign-in">
          {t('start.signIn')}{' '}
          <Link
            href={`/login?next=${encodeURIComponent(here)}` as Route}
            className="underline underline-offset-4"
          >
            {t('signIn')}
          </Link>
        </p>
      ) : (
        <p className="text-sm text-foreground-muted" data-testid="talk-closed">
          {t('start.closed')}
        </p>
      )}
    </section>
  );
}
