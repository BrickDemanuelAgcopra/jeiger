/**
 * One menu (P98b · `RST-3`): its name and place, its sections ("categories")
 * and each section's dishes — price in the menu's currency, dietary marks,
 * popular, photos, available — with the form that adds a section.
 *
 * A dish is edited on its own page (`dishes/:itemId`), because a dish carries
 * a photo checklist of the whole gallery and a menu of eighty dishes would
 * draw it eighty times. Archiving here is archiving: nothing is deleted, and
 * a menu or section archived takes its dishes with it (P98a).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { MENU_MAX_ITEMS, MENU_MAX_SECTIONS } from '@jeiger/contracts';
import { Badge, formatMoney } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import {
  ArchiveMenuForm,
  ArchiveSectionForm,
  MenuDetailsForm,
  SectionForm,
} from '@/components/menus/menu-forms';
import { MenuTabs } from '@/components/menus/menu-tabs';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { menuPath } from '@/lib/menus';
import { membership } from '@/lib/server/memberships';
import { dietaryMarks, menuOf } from '@/lib/server/menus';

const MANAGE = 'permission.menu.manage';

const DONE = new Set(['dish', 'dish-archived']);

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('menus');
  return { title: t('title') };
}

export default async function MenuPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; menuId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId, menuId }, query, t, locale] = await Promise.all([
    params,
    searchParams,
    getTranslations('menus'),
    getLocale(),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const [read, marks] = await Promise.all([menuOf(businessId, menuId), dietaryMarks()]);
  if (!read.ok && read.reason === 'not_found') notFound();
  const done = typeof query['done'] === 'string' && DONE.has(query['done']) ? query['done'] : null;

  if (!read.ok) {
    return (
      <>
        <PageHeader title={t('title')} />
        <MenuTabs businessId={businessId} active="" />
        <ReadNotice reason={read.reason} />
      </>
    );
  }

  const menu = read.data;
  const labelOf = new Map((marks.ok ? marks.data : []).map((mark) => [mark.key, mark.label]));
  const dishes = menu.sections.reduce((sum, section) => sum + section.items.length, 0);

  return (
    <>
      <PageHeader
        title={menu.name}
        description={t('menuSubtitle', { currency: menu.currency })}
        actions={
          <Link
            href={menuPath(businessId) as Route}
            className="text-sm text-link underline underline-offset-2"
          >
            {t('allMenus')}
          </Link>
        }
      />
      <MenuTabs businessId={businessId} active="" />

      {done === null ? null : (
        <output className="block text-sm text-success" data-testid="menu-done">
          {t(`done.${done}`)}
        </output>
      )}

      <Panel title={t('detailsTitle')} description={t('detailsHint', { currency: menu.currency })}>
        <div className="space-y-6">
          <MenuDetailsForm
            businessId={businessId}
            menuId={menu.id}
            name={menu.name}
            description={menu.description}
            position={menu.position}
            csrfField={<CsrfField />}
          />
          <div className="space-y-2 border-t border-border pt-4">
            <p className="text-sm text-foreground-muted">{t('archiveMenuHint')}</p>
            <ArchiveMenuForm
              businessId={businessId}
              menuId={menu.id}
              menuName={menu.name}
              csrfField={<CsrfField />}
            />
          </div>
        </div>
      </Panel>

      {menu.sections.length === 0 ? (
        <Panel title={t('sectionsTitle')}>
          <EmptyNotice>{t('noSections')}</EmptyNotice>
        </Panel>
      ) : (
        menu.sections.map((section) => (
          <Panel
            key={section.id}
            title={section.name}
            description={section.description ?? undefined}
            actions={
              <Link
                href={
                  `${menuPath(businessId, `${encodeURIComponent(menu.id)}/dishes/new`)}?section=${encodeURIComponent(section.id)}` as Route
                }
                className="text-sm text-link underline underline-offset-2"
                aria-label={t('addDishTo', { name: section.name })}
                prefetch={false}
                data-testid={`dish-add-${section.id}`}
              >
                {t('addDish')}
              </Link>
            }
          >
            <div className="space-y-6" data-testid={`section-${section.id}`}>
              {section.items.length === 0 ? (
                <EmptyNotice>{t('noDishes')}</EmptyNotice>
              ) : (
                <ul className="divide-y divide-border">
                  {section.items.map((item) => (
                    <li
                      key={item.id}
                      id={`dish-${item.id}`}
                      className="flex flex-wrap items-baseline justify-between gap-3 py-3 first:pt-0 last:pb-0"
                      data-testid={`dish-${item.id}`}
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                          <span className="font-medium">{item.name}</span>
                          <span className="text-sm tabular-nums" data-testid="dish-price-shown">
                            {item.priceMinor === null
                              ? t('noPrice')
                              : formatMoney(item.priceMinor, menu.currency, locale)}
                          </span>
                          {item.popular ? <Badge size="sm">{t('popularBadge')}</Badge> : null}
                          {item.available ? null : <Badge size="sm">{t('unavailableBadge')}</Badge>}
                        </div>
                        {item.dietary.length === 0 ? null : (
                          <p className="text-sm text-foreground-muted">
                            {item.dietary.map((key) => labelOf.get(key) ?? key).join(' · ')}
                          </p>
                        )}
                        {item.photoIds.length === 0 ? null : (
                          <p className="text-xs text-foreground-muted">
                            {t('photoCount', { count: item.photoIds.length })}
                          </p>
                        )}
                      </div>
                      <Link
                        href={
                          menuPath(
                            businessId,
                            `${encodeURIComponent(menu.id)}/dishes/${encodeURIComponent(item.id)}`,
                          ) as Route
                        }
                        className="text-sm text-link underline underline-offset-2"
                        aria-label={t('editDishLabel', { name: item.name })}
                        /*
                         * Not prefetched: in WebKit a link to a route never
                         * visited, clicked right after a Server Action's
                         * redirect (adding a dish lands here), fetched the page
                         * (200) and never committed it. With the prefetch off
                         * it navigates (the P98b browser run; Chromium never
                         * showed it).
                         */
                        prefetch={false}
                      >
                        {t('edit')}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
              <details className="border-t border-border pt-4">
                <summary className="cursor-pointer text-sm">{t('sectionSettings')}</summary>
                <div className="mt-4 space-y-4">
                  <SectionForm
                    businessId={businessId}
                    menuId={menu.id}
                    section={section}
                    csrfField={<CsrfField />}
                  />
                  <p className="text-sm text-foreground-muted">{t('archiveSectionHint')}</p>
                  <ArchiveSectionForm
                    businessId={businessId}
                    sectionId={section.id}
                    sectionName={section.name}
                    csrfField={<CsrfField />}
                  />
                </div>
              </details>
            </div>
          </Panel>
        ))
      )}

      <Panel
        title={t('newSection')}
        description={t('newSectionHint', {
          sections: MENU_MAX_SECTIONS,
          dishes: MENU_MAX_ITEMS,
          current: dishes,
        })}
      >
        <SectionForm businessId={businessId} menuId={menu.id} csrfField={<CsrfField />} />
      </Panel>
    </>
  );
}
