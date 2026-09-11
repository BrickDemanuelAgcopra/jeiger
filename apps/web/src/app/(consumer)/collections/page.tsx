/**
 * `/collections` — `COL-1`, feature map §18.
 *
 * > "Save business/product/event, default 'Want to go' & **Wishlist**
 * > collections · Create/rename/describe collections … Featured/city
 * > collections, Explore Weekly"
 *
 * ## The two defaults are always first, and they are not deletable
 *
 * `DEFAULT_COLLECTION_KINDS` is `want_to_go` and `wishlist`, created by
 * `apps/api` at registration — so this page never has to create one before it
 * can render, and the API refuses to delete one. The ordering is this page's
 * choice: they are where everything lands by default and therefore where
 * somebody looks first.
 *
 * ## The editorial row is public and may be empty
 *
 * `GET /collections/editorial` serves "featured and city collections and
 * Explore Weekly", curated through the admin console. Nothing is curated on a
 * fresh installation, so the section simply does not render.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { DEFAULT_COLLECTION_KINDS, type CollectionKind } from '@jeiger/contracts';

import { CreateCollectionForm } from '@/components/collections/create-collection-form';
import { csrfToken } from '@/lib/server/csrf';
import { editorialCollections, myCollections } from '@/lib/server/content';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('collections');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

export default async function CollectionsPage(): Promise<React.JSX.Element> {
  const [t, signedIn] = await Promise.all([getTranslations('collections'), hasSessionCookie()]);

  // `/collections` is not in `PUBLIC_PREFIXES`, so `proxy.ts` has already
  // redirected — this is the second check the app's own rule asks for, because
  // a route table is a routing decision rather than an authorisation one.
  if (!signedIn) redirect(`/login?next=${encodeURIComponent('/collections')}`);

  const [csrf, mine, editorial] = await Promise.all([
    csrfToken(),
    myCollections(),
    editorialCollections(),
  ]);

  const defaults = mine.filter((collection) => isDefault(collection.kind));
  const custom = mine.filter((collection) => !isDefault(collection.kind));

  return (
    <div className="flex flex-col gap-8">
      <h1 className="text-heading-lg">{t('heading')}</h1>

      <section aria-labelledby="defaults-heading" className="flex flex-col gap-3">
        <h2 id="defaults-heading" className="text-heading-sm">
          {t('defaults')}
        </h2>
        <CollectionCards collections={defaults} emptyLabel={t('noDefaults')} />
      </section>

      <section aria-labelledby="custom-heading" className="flex flex-col gap-3">
        <h2 id="custom-heading" className="text-heading-sm">
          {t('custom')}
        </h2>
        <CollectionCards collections={custom} emptyLabel={t('noCustom')} />
        <CreateCollectionForm csrf={csrf} />
      </section>

      {editorial.length === 0 ? null : (
        <section aria-labelledby="editorial-heading" className="flex flex-col gap-3">
          <h2 id="editorial-heading" className="text-heading-sm">
            {t('editorial')}
          </h2>
          <CollectionCards collections={editorial} emptyLabel={t('noEditorial')} />
        </section>
      )}
    </div>
  );
}

function isDefault(kind: CollectionKind): boolean {
  return (DEFAULT_COLLECTION_KINDS as readonly string[]).includes(kind);
}

function CollectionCards({
  collections,
  emptyLabel,
}: {
  readonly collections: readonly {
    id: string;
    name: string;
    description: string | null;
    itemCount: number;
  }[];
  readonly emptyLabel: string;
}): React.JSX.Element {
  if (collections.length === 0) {
    return <p className="text-sm text-foreground-muted">{emptyLabel}</p>;
  }

  return (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {collections.map((collection) => (
        <li key={collection.id} className="rounded-lg border border-border p-4">
          <h3 className="text-sm font-medium">
            <Link
              href={`/collections/${collection.id}`}
              className="underline-offset-4 hover:underline"
            >
              {collection.name}
            </Link>
          </h3>
          {collection.description === null ? null : (
            <p className="mt-1 line-clamp-2 text-sm text-foreground-muted">
              {collection.description}
            </p>
          )}
          <p className="mt-2 text-xs text-foreground-subtle">{collection.itemCount}</p>
        </li>
      ))}
    </ul>
  );
}
