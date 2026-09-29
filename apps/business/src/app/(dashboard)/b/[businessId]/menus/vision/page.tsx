/**
 * Menu Vision (P98b · `RST-3`; feature map §22 row 5, §29, §33; the API is
 * P98a's, ADR-132): a photograph of a printed menu, read into a **draft** a
 * person reviews before anything is published.
 *
 * The photograph is one of the listing's own (the API refuses anything else),
 * so the form offers the gallery and — for somebody who may add to it
 * (`permission.business.edit`, which the upload route asks) — an uploader.
 * Reading asks the `menu_vision` capability and the owner's plan; the form is
 * drawn whatever they say, and the refusal is the answer (P81b). A 503 arrives
 * with no sentence (`AllExceptionsFilter` strips it, q680), so the page words
 * what one means before anybody presses the button: nothing was stored.
 *
 * Below it, every draft still waiting for review (`GET …/menu-imports`, the
 * narrow read P98b added), so a draft somebody walked away from is found again.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { MenuImportForm } from '@/components/menus/menu-forms';
import { MenuTabs } from '@/components/menus/menu-tabs';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { menuPath } from '@/lib/menus';
import { gallery, toPhotoOptions } from '@/lib/server/media';
import { membership } from '@/lib/server/memberships';
import { openMenuImports } from '@/lib/server/menus';

const MANAGE = 'permission.menu.manage';
/** What the upload route asks of a gallery photo (`MediaOwnerRegistry`, `business`). */
const UPLOAD = 'permission.business.edit';

const DONE = new Set(['discarded']);

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('menus');
  return { title: t('tabs.vision') };
}

export default async function MenuVisionPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query, t, format] = await Promise.all([
    params,
    searchParams,
    getTranslations('menus'),
    getFormatter(),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const [photos, drafts] = await Promise.all([gallery(businessId), openMenuImports(businessId)]);
  const done = typeof query['done'] === 'string' && DONE.has(query['done']) ? query['done'] : null;

  return (
    <>
      <PageHeader title={t('tabs.vision')} description={t('vision.subtitle')} />
      <MenuTabs businessId={businessId} active="vision" />

      {done === null ? null : (
        <output className="block text-sm text-success" data-testid="vision-done">
          {t(`done.${done}`)}
        </output>
      )}

      <Panel title={t('vision.formTitle')} description={t('vision.formHint')}>
        {photos.ok ? null : <ReadNotice reason={photos.reason} />}
        <MenuImportForm
          businessId={businessId}
          photos={photos.ok ? toPhotoOptions(photos.data) : []}
          mayUpload={can(mine, UPLOAD)}
          csrfField={<CsrfField />}
        />
        <p className="mt-4 text-xs text-foreground-muted">{t('vision.unavailableHint')}</p>
      </Panel>

      <Panel title={t('vision.draftsTitle')} description={t('vision.draftsHint')}>
        {!drafts.ok ? (
          <ReadNotice reason={drafts.reason} />
        ) : drafts.data.length === 0 ? (
          <EmptyNotice>{t('vision.noDrafts')}</EmptyNotice>
        ) : (
          <ul className="divide-y divide-border" data-testid="vision-drafts">
            {drafts.data.map((draft) => {
              const dishes = draft.draft.sections.reduce(
                (sum, section) => sum + section.items.length,
                0,
              );
              return (
                <li
                  key={draft.id}
                  className="flex flex-wrap items-baseline justify-between gap-3 py-3 first:pt-0 last:pb-0"
                  data-testid={`vision-draft-${draft.id}`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-medium">{draft.draft.name}</p>
                    <p className="text-sm text-foreground-muted">
                      {t('vision.draftSummary', {
                        when: format.dateTime(new Date(draft.createdAt), {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        }),
                        currency: draft.currency,
                        sections: draft.draft.sections.length,
                        dishes,
                      })}
                    </p>
                  </div>
                  <Link
                    href={menuPath(businessId, `vision/${encodeURIComponent(draft.id)}`) as Route}
                    className="text-sm text-link underline underline-offset-2"
                    aria-label={t('vision.reviewLabel', { name: draft.draft.name })}
                    // Reached after a redirect; see the menu page's Edit link (WebKit).
                    prefetch={false}
                  >
                    {t('vision.review')}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </>
  );
}
