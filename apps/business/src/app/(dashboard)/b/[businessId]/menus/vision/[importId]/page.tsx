/**
 * Reviewing a Menu Vision draft (P98b · `RST-3`).
 *
 * The draft is what the model read, with prices already parsed on the server
 * and every dietary word that matched no catalogued mark **kept aside** — shown
 * here, never put on a dish (P98a). The reviewer edits, removes and adds rows,
 * then **applies** (one new menu, in the import's currency) or **discards**.
 * Neither asks the plan: the reading was paid for when it was made.
 *
 * An import already applied or discarded is a sentence and a link, never the
 * editor — its buttons would only answer `import_closed`.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { IdSchema } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { DiscardDraftForm, DraftEditor } from '@/components/menus/menu-forms';
import { MenuTabs } from '@/components/menus/menu-tabs';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { menuPath } from '@/lib/menus';
import { membership } from '@/lib/server/memberships';
import { dietaryMarks, menuImport } from '@/lib/server/menus';

const MANAGE = 'permission.menu.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('menus.draft');
  return { title: t('title') };
}

export default async function MenuDraftPage({
  params,
}: {
  readonly params: Promise<{ businessId: string; importId: string }>;
}): Promise<React.JSX.Element> {
  const [{ businessId, importId }, t] = await Promise.all([params, getTranslations('menus')]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;
  // The API answers 400 for a malformed id; this is simply not a draft.
  if (!IdSchema.safeParse(importId).success) notFound();

  const [read, marks] = await Promise.all([menuImport(businessId, importId), dietaryMarks()]);
  if (!read.ok && read.reason === 'not_found') notFound();
  if (!read.ok) return <ReadNotice reason={read.reason} />;

  const draft = read.data;

  return (
    <>
      <PageHeader
        title={t('draft.title')}
        description={t('draft.subtitle', { currency: draft.currency })}
        actions={
          <Link
            href={menuPath(businessId, 'vision') as Route}
            className="text-sm text-link underline underline-offset-2"
          >
            {t('draft.back')}
          </Link>
        }
      />
      <MenuTabs businessId={businessId} active="vision" />

      {draft.status === 'applied' ? (
        <Panel title={t('draft.appliedTitle')}>
          <p className="text-sm" data-testid="draft-closed">
            {t('draft.applied')}{' '}
            {draft.appliedMenuId === null ? null : (
              <Link
                href={menuPath(businessId, encodeURIComponent(draft.appliedMenuId)) as Route}
                className="text-link underline underline-offset-2"
              >
                {t('draft.openMenu')}
              </Link>
            )}
          </p>
        </Panel>
      ) : draft.status === 'discarded' ? (
        <Panel title={t('draft.discardedTitle')}>
          <p className="text-sm" data-testid="draft-closed">
            {t('draft.discarded')}
          </p>
        </Panel>
      ) : (
        <>
          {draft.unmatchedDietary.length === 0 ? null : (
            <Panel title={t('draft.unmatchedTitle')} description={t('draft.unmatchedHint')}>
              <ul className="flex flex-wrap gap-2" data-testid="draft-unmatched">
                {draft.unmatchedDietary.map((word) => (
                  <li key={word} className="rounded-md border border-border px-2 py-0.5 text-sm">
                    {word}
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          <Panel title={t('draft.formTitle')} description={t('draft.formHint')}>
            {marks.ok ? null : <ReadNotice reason={marks.reason} />}
            <DraftEditor
              businessId={businessId}
              importId={draft.id}
              currency={draft.currency}
              draft={draft.draft}
              dietary={marks.ok ? marks.data : []}
              csrfField={<CsrfField />}
            />
          </Panel>
          <Panel title={t('draft.discardTitle')} description={t('draft.discardHint')}>
            <DiscardDraftForm
              businessId={businessId}
              importId={draft.id}
              csrfField={<CsrfField />}
            />
          </Panel>
        </>
      )}
    </>
  );
}
