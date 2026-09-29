/**
 * Menus (P98b · `RST-3`; feature map §22 row 5 "Menu & ordering", Business
 * column "Configure/integrate"; the API is P98a's, ADR-132).
 *
 * Every active menu with how much is on it, and the form that starts a new
 * one. A menu's **currency is chosen here and never again** — every price on
 * it is a number of that currency, and re-denominating is a new menu — so the
 * form says so.
 *
 * `permission.menu.manage`, which every menu route asks; the Restaurant
 * Suite's switch is asked by the write, whose refusal is the answer (P81b).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { MENU_MAX_MENUS } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { NewMenuForm } from '@/components/menus/menu-forms';
import { MenuTabs } from '@/components/menus/menu-tabs';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { menuPath } from '@/lib/menus';
import { membership } from '@/lib/server/memberships';
import { menus, openMenuImports } from '@/lib/server/menus';

const MANAGE = 'permission.menu.manage';

/** The outcomes a redirect to this page may name — a closed list, anything else is nothing. */
const DONE = new Set(['archived']);

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('menus');
  return { title: t('title') };
}

export default async function MenusPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query, t] = await Promise.all([
    params,
    searchParams,
    getTranslations('menus'),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const [list, drafts] = await Promise.all([menus(businessId), openMenuImports(businessId)]);
  const done = typeof query['done'] === 'string' && DONE.has(query['done']) ? query['done'] : null;

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <MenuTabs businessId={businessId} active="" />

      {done === null ? null : (
        <output className="block text-sm text-success" data-testid="menus-done">
          {t(`done.${done}`)}
        </output>
      )}

      {drafts.ok && drafts.data.length > 0 ? (
        <p className="text-sm" data-testid="menus-drafts-waiting">
          {t('draftsWaiting', { count: drafts.data.length })}{' '}
          <Link
            href={menuPath(businessId, 'vision') as Route}
            className="text-link underline underline-offset-2"
          >
            {t('reviewDrafts')}
          </Link>
        </p>
      ) : null}

      <Panel title={t('listTitle')} description={t('listHint', { max: MENU_MAX_MENUS })}>
        {!list.ok ? (
          <ReadNotice reason={list.reason} />
        ) : list.data.menus.length === 0 ? (
          <EmptyNotice>{t('empty')}</EmptyNotice>
        ) : (
          <ul className="divide-y divide-border" data-testid="menu-list">
            {list.data.menus.map((menu) => {
              const dishes = menu.sections.reduce((sum, section) => sum + section.items.length, 0);
              return (
                <li
                  key={menu.id}
                  className="flex flex-wrap items-baseline justify-between gap-3 py-3 first:pt-0 last:pb-0"
                  data-testid={`menu-${menu.id}`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-medium">{menu.name}</p>
                    <p className="text-sm text-foreground-muted">
                      {t('summary', {
                        currency: menu.currency,
                        sections: menu.sections.length,
                        dishes,
                      })}
                    </p>
                  </div>
                  <Link
                    href={menuPath(businessId, encodeURIComponent(menu.id)) as Route}
                    className="text-sm text-link underline underline-offset-2"
                    aria-label={t('openLabel', { name: menu.name })}
                    // Reached after a redirect; see the menu page's Edit link (WebKit).
                    prefetch={false}
                  >
                    {t('open')}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <Panel title={t('newMenu')} description={t('newMenuHint')}>
        <NewMenuForm businessId={businessId} csrfField={<CsrfField />} />
      </Panel>
    </>
  );
}
