/**
 * The Portfolio console (P82b · `PAGE-1`; feature map §25 row 3).
 *
 * ## `@Requires('portfolio')` is the API's, and this screen does not guess it
 *
 * The key resolves the plan cell **and** `TAX-4`'s category rule in one pass,
 * and the category half needs the listing's categories — which the guard puts
 * on the *write* request alone. So there is nothing this app could read to
 * decide in advance whether a save will be allowed, and a page that hid the
 * editor on a guess would hide it from businesses that do hold the key. The
 * editor is drawn; a refusal comes back as `reason: 'plan'` with the API's own
 * `upgradePath`.
 *
 * Taking an album down carries no capability at all, so a lapsed plan still
 * lets a business remove its own work — and the public read simply stops
 * showing the albums, which is a rendering decision rather than a deletion.
 *
 * ## "AI organization" is not here
 *
 * Feature map §25 row 3 ends with those two words. `PortfolioAiService`
 * exists, `business.portfolio_ai_prompt_key` ships `null` so the model is never
 * asked, and — the part that decides this screen — **no controller route
 * exposes it**. A button that called nothing would be a lie, so the panel says
 * the suggestion is not available yet (PRD §12 q549).
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { CUSTOM_CTA_ACTIONS } from '@jeiger/contracts';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { AlbumEditor, AlbumRowActions } from '@/components/page/album-forms';
import { can } from '@/lib/membership';
import { businessPath } from '@/lib/routes';
import { listAlbums, portfolioRules } from '@/lib/server/business-page';
import { gallery, toPhotoOptions } from '@/lib/server/media';
import { membership } from '@/lib/server/memberships';

const MARKETING = 'permission.marketing.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('portfolio');
  return { title: t('title') };
}

export default async function PortfolioPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query, t, tc] = await Promise.all([
    params,
    searchParams,
    getTranslations('portfolio'),
    getTranslations('pageUpgrades.ctaOptions'),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MARKETING)) return <PermissionRequired permission={MARKETING} />;

  const [albums, photos, rules] = await Promise.all([
    listAlbums(businessId),
    gallery(businessId),
    portfolioRules(businessId),
  ]);

  const options = photos.ok ? toPhotoOptions(photos.data) : [];
  // A refused rules read draws "no labels are defined yet" rather than a
  // guessed vocabulary, and an empty currency rather than an invented one.
  const labels = rules.ok ? rules.data.labels : [];
  const currency = rules.ok ? rules.data.currency : '';
  const ctaOptions: Record<string, string> = {};
  for (const action of CUSTOM_CTA_ACTIONS) ctaOptions[action] = tc(action);

  const wanted = typeof query['album'] === 'string' ? query['album'] : undefined;
  const editing = albums.ok ? albums.data.items.find((album) => album.id === wanted) : undefined;
  const ids = albums.ok ? albums.data.items.map((album) => album.id) : [];

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      <Panel title={editing === undefined ? t('new') : t('editing')}>
        <AlbumEditor
          businessId={businessId}
          csrfField={<CsrfField />}
          photos={options}
          {...(editing === undefined ? {} : { album: editing })}
          labels={labels}
          currency={currency}
          ctaOptions={ctaOptions}
        />
        <p className="mt-3 text-sm text-foreground-muted">{t('aiOrganize')}</p>
        {editing === undefined ? null : (
          <p className="mt-3 text-sm">
            <Link
              href={businessPath(businessId, 'portfolio')}
              className="underline underline-offset-4"
            >
              {t('cancel')}
            </Link>
          </p>
        )}
      </Panel>

      <Panel title={t('list')}>
        {!albums.ok ? (
          <ReadNotice reason={albums.reason} />
        ) : albums.data.items.length === 0 ? (
          <EmptyNotice>{t('empty')}</EmptyNotice>
        ) : (
          <ul className="space-y-4">
            {albums.data.items.map((album) => (
              <li key={album.id} className="space-y-2 rounded-md border border-border p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="type-title-sm flex-1">{album.title}</h3>
                  <Badge tone={album.status === 'published' ? 'success' : 'neutral'}>
                    {t(`statuses.${album.status}`)}
                  </Badge>
                </div>

                <p className="text-sm text-foreground-muted">
                  {album.items.length} · {t('order')} {album.position + 1}
                </p>

                <div className="flex flex-wrap items-center gap-3">
                  <Link
                    href={`${businessPath(businessId, 'portfolio')}?album=${encodeURIComponent(album.id)}`}
                    className="text-sm underline underline-offset-4"
                  >
                    {t('editing')}
                  </Link>
                  <AlbumRowActions
                    businessId={businessId}
                    csrfField={<CsrfField />}
                    albumId={album.id}
                    albumIds={ids}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
