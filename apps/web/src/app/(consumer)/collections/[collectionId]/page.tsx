/**
 * `/collections/:id` — one collection (`COL-1`, feature map §18).
 *
 * ## The affordances come from `relation`
 *
 * `CollectionResponse.relation` is `owner | collaborator | viewer`, and its own
 * comment says "clients render affordances from this". So this page never
 * compares the viewer's id to `ownerId`: the API has already answered the
 * question, and a second copy of it here would get collaborators wrong.
 *
 * ## A public collection is readable without an account
 *
 * `GET /collections/:id` is `@Public()` — "so a public collection is readable by
 * a logged-out visitor" — and a 403 or a 404 reaches this page as `null`, which
 * is a 404. That is the right answer for a private collection somebody guessed
 * the id of: "not found" leaks nothing, while "forbidden" confirms it exists.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';

import { glassPanel } from '@/lib/glass';
import { CollectionEntries } from '@/components/collections/collection-entries';
import { CollectionSettings } from '@/components/collections/collection-settings';
import { collaborators, collection, collectionItems } from '@/lib/server/content';
import { csrfToken } from '@/lib/server/csrf';
import { absoluteUrl } from '@/lib/server/site';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ collectionId: string }>;
}): Promise<Metadata> {
  const { collectionId } = await params;
  const found = await collection(collectionId);

  if (found === null) return { title: 'Not found', robots: { index: false } };

  return {
    title: found.name,
    ...(found.description === null ? {} : { description: found.description }),
    /*
     * Only a `public` collection is indexable. `LISTED_VISIBILITIES` is
     * `public` alone — an `unlisted` collection is reachable by its link and
     * deliberately not listed, and indexing one would defeat the distinction
     * the two visibilities exist to make.
     */
    robots: { index: found.visibility === 'public', follow: true },
  };
}

export default async function CollectionPage({
  params,
}: {
  readonly params: Promise<{ collectionId: string }>;
}): Promise<React.JSX.Element> {
  const { collectionId } = await params;

  const [found, t, locale, csrf] = await Promise.all([
    collection(collectionId),
    getTranslations('collections'),
    getLocale(),
    csrfToken(),
  ]);

  if (found === null) notFound();

  const editable = found.relation === 'owner' || found.relation === 'collaborator';

  const [items, people] = await Promise.all([
    collectionItems(found.id),
    // Only the owner may see who has been invited: a collaborator list is a
    // list of accounts, and `GET /collections/:id/collaborators` answers 403
    // for anybody else — so it is not asked for.
    found.relation === 'owner' ? collaborators(found.id) : Promise.resolve([]),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className="type-h1">{found.name}</h1>
        {found.description === null ? null : (
          <p className="text-foreground-muted">{found.description}</p>
        )}
        <p className="text-sm text-foreground-subtle">
          {t('meta', {
            items: found.itemCount,
            followers: found.followerCount,
            collaborators: found.collaboratorCount,
          })}
        </p>
      </header>

      <CollectionSettings
        csrf={csrf}
        collection={found}
        shareUrl={found.shareSlug === null ? null : absoluteUrl(`/c/${found.shareSlug}`)}
        relation={found.relation}
      />

      {people.length === 0 ? null : (
        <section
          aria-labelledby="collaborators-heading"
          className={glassPanel('flex flex-col gap-2 p-5 sm:p-6')}
        >
          <h2 id="collaborators-heading" className="type-h3">
            {t('collaborators')}
          </h2>
          <ul className="flex flex-col gap-1 text-sm text-foreground-muted">
            {people.map((person) => (
              <li key={person.userId}>
                {person.userId} · {t(`inviteStatus.${person.status}`)}
              </li>
            ))}
          </ul>
        </section>
      )}

      <CollectionEntries
        csrf={csrf}
        collectionId={found.id}
        items={items}
        editable={editable}
        locale={locale}
        list={found}
      />
    </div>
  );
}
