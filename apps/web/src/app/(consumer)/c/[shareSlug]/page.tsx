/**
 * `/c/:shareSlug` — a collection opened from its share link (`COL-1`).
 *
 * ## A separate route from `/collections/:id`, on purpose
 *
 * The share slug is "the opaque half of the share URL" and is what makes an
 * `unlisted` collection reachable without listing it. Routing it through the id
 * page would mean either exposing the id in the URL somebody was given, or
 * redirecting — and a redirect to an id-based URL is a link that stops working
 * the moment the share is revoked, in a way that reads as a broken page rather
 * than as a revoked link.
 *
 * It is also **public** in `lib/routes.ts`: a share link that demanded an
 * account before showing anything would not be a share link, and
 * `GET /collections/shared/:shareSlug` is `@Public()` for the same reason.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';

import { CollectionEntries } from '@/components/collections/collection-entries';
import { sharedCollection, sharedCollectionItems } from '@/lib/server/content';
import { csrfToken } from '@/lib/server/csrf';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ shareSlug: string }>;
}): Promise<Metadata> {
  const { shareSlug } = await params;
  const found = await sharedCollection(shareSlug);

  if (found === null) return { title: 'Not found', robots: { index: false } };

  return {
    title: found.name,
    ...(found.description === null ? {} : { description: found.description }),
    /*
     * Never indexed, whatever the visibility. A share slug is a capability
     * somebody was handed; putting it in a search index would hand it to
     * everybody, which is exactly what `unlisted` exists to avoid. The
     * collection's own page is the indexable one when it is `public`.
     */
    robots: { index: false, follow: false },
  };
}

export default async function SharedCollectionPage({
  params,
}: {
  readonly params: Promise<{ shareSlug: string }>;
}): Promise<React.JSX.Element> {
  const { shareSlug } = await params;

  const [found, t, locale, csrf] = await Promise.all([
    sharedCollection(shareSlug),
    getTranslations('collections'),
    getLocale(),
    csrfToken(),
  ]);

  if (found === null) notFound();

  // By slug: an unlisted collection is not readable by its id (P94d).
  const items = await sharedCollectionItems(shareSlug);

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <p className="text-sm text-foreground-subtle">{t('sharedWithYou')}</p>
        <h1 className="type-h1">{found.name}</h1>
        {found.description === null ? null : (
          <p className="text-foreground-muted">{found.description}</p>
        )}
      </header>

      <CollectionEntries
        csrf={csrf}
        collectionId={found.id}
        items={items}
        // A share link is a read. Editing goes through the collection's own
        // page, which requires the relation the API answers with there.
        editable={false}
        locale={locale}
        list={found}
      />
    </div>
  );
}
