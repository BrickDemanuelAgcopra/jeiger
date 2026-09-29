/**
 * One dish (P98b · `RST-3`): everything a dish carries, and taking it off the
 * menu. The dish is found in its menu as the API lists it — there is no
 * per-dish read — so an id that is not on this menu is `notFound()`.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { MENU_ITEM_MAX_PHOTOS } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { ArchiveDishForm, DishForm } from '@/components/menus/menu-forms';
import { MenuTabs } from '@/components/menus/menu-tabs';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { menuPath } from '@/lib/menus';
import { gallery, toPhotoOptions } from '@/lib/server/media';
import { membership } from '@/lib/server/memberships';
import { dietaryMarks, menuOf } from '@/lib/server/menus';

const MANAGE = 'permission.menu.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('menus');
  return { title: t('editDish') };
}

export default async function DishPage({
  params,
}: {
  readonly params: Promise<{ businessId: string; menuId: string; itemId: string }>;
}): Promise<React.JSX.Element> {
  const [{ businessId, menuId, itemId }, t] = await Promise.all([params, getTranslations('menus')]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const [read, marks, photos] = await Promise.all([
    menuOf(businessId, menuId),
    dietaryMarks(),
    gallery(businessId),
  ]);
  if (!read.ok && read.reason === 'not_found') notFound();
  if (!read.ok) return <ReadNotice reason={read.reason} />;

  const menu = read.data;
  const section = menu.sections.find((candidate) =>
    candidate.items.some((item) => item.id === itemId),
  );
  const item = section?.items.find((candidate) => candidate.id === itemId);
  if (section === undefined || item === undefined) notFound();

  return (
    <>
      <PageHeader
        title={item.name}
        description={t('dishIn', { section: section.name, menu: menu.name })}
        actions={
          <Link
            href={menuPath(businessId, encodeURIComponent(menu.id)) as Route}
            className="text-sm text-link underline underline-offset-2"
          >
            {t('backTo', { name: menu.name })}
          </Link>
        }
      />
      <MenuTabs businessId={businessId} active="" />
      <Panel title={t('editDish')}>
        {marks.ok ? null : <ReadNotice reason={marks.reason} />}
        <DishForm
          businessId={businessId}
          menuId={menu.id}
          sectionId={section.id}
          currency={menu.currency}
          item={item}
          dietary={marks.ok ? marks.data : []}
          photos={photos.ok ? toPhotoOptions(photos.data) : []}
          photoMax={MENU_ITEM_MAX_PHOTOS}
          csrfField={<CsrfField />}
        />
      </Panel>
      <Panel title={t('archiveDish')} description={t('archiveDishHint')}>
        <ArchiveDishForm
          businessId={businessId}
          menuId={menu.id}
          itemId={item.id}
          itemName={item.name}
          csrfField={<CsrfField />}
        />
      </Panel>
    </>
  );
}
