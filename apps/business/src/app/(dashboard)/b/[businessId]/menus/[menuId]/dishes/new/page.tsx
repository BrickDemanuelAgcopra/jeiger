/**
 * A new dish in one section of one menu (P98b · `RST-3`).
 *
 * `?section=` must be a section of **this** menu as the API lists it; a
 * missing or hand-edited one is `notFound()` rather than a form that would
 * post to a section the manager never chose. The price box is read in the
 * menu's currency, the dietary boxes are the taxonomy's catalogue and the
 * photos are the listing's own gallery (`MED-1`) — the three things the API
 * checks on the write.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { MENU_ITEM_MAX_PHOTOS } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { DishForm } from '@/components/menus/menu-forms';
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
  return { title: t('newDish') };
}

export default async function NewDishPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; menuId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId, menuId }, query, t] = await Promise.all([
    params,
    searchParams,
    getTranslations('menus'),
  ]);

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

  const sectionId = typeof query['section'] === 'string' ? query['section'] : '';
  const section = read.data.sections.find((candidate) => candidate.id === sectionId);
  if (section === undefined) notFound();

  return (
    <>
      <PageHeader
        title={t('newDishIn', { section: section.name })}
        description={t('menuSubtitle', { currency: read.data.currency })}
        actions={
          <Link
            href={menuPath(businessId, encodeURIComponent(read.data.id)) as Route}
            className="text-sm text-link underline underline-offset-2"
          >
            {t('backTo', { name: read.data.name })}
          </Link>
        }
      />
      <MenuTabs businessId={businessId} active="" />
      <Panel title={t('newDish')}>
        {marks.ok ? null : <ReadNotice reason={marks.reason} />}
        <DishForm
          businessId={businessId}
          menuId={read.data.id}
          sectionId={section.id}
          currency={read.data.currency}
          dietary={marks.ok ? marks.data : []}
          photos={photos.ok ? toPhotoOptions(photos.data) : []}
          photoMax={MENU_ITEM_MAX_PHOTOS}
          csrfField={<CsrfField />}
        />
      </Panel>
    </>
  );
}
