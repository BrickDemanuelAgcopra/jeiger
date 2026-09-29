/**
 * Ordering (P98b · `RST-3`; feature map §22 row 5 "order online,
 * delivery/takeout/catering"; the API is P98a's, ADR-132).
 *
 * JEIGER takes no food order itself: a restaurant links a provider for a mode,
 * and the listing's Order button sends the guest there. The form offers the
 * providers `GET …/ordering/links` names **today**, each with the modes it
 * serves that are not linked yet — one active link per provider and mode is
 * the API's rule — so every choice is one the API accepts.
 *
 * Two facts about a link are the API's and are shown, never inferred: whether
 * its provider is still switched on (`available` — a link to one that is not
 * is kept, and no guest sees it), and whether the provider **reports orders
 * back** (`reportsOrders`), which is the only way an order from JEIGER earns
 * a commission. `direct`, the restaurant's own page, reports nothing (q883).
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { OrderingLinkForm, UnlinkForm } from '@/components/menus/menu-forms';
import { MenuTabs } from '@/components/menus/menu-tabs';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { isDormant, linkableProviders } from '@/lib/menus';
import { membership } from '@/lib/server/memberships';
import { orderingLinks } from '@/lib/server/menus';

const MANAGE = 'permission.menu.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('menus');
  return { title: t('tabs.ordering') };
}

export default async function OrderingPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, t, format] = await Promise.all([
    params,
    getTranslations('menus.ordering'),
    getFormatter(),
  ]);
  const tabs = await getTranslations('menus.tabs');

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const read = await orderingLinks(businessId);
  const providerName = (key: string): string => (key === 'direct' ? t('providers.direct') : key);

  return (
    <>
      <PageHeader title={tabs('ordering')} description={t('subtitle')} />
      <MenuTabs businessId={businessId} active="ordering" />

      {!read.ok ? (
        <Panel title={t('linksTitle')}>
          <ReadNotice reason={read.reason} />
        </Panel>
      ) : (
        <>
          <Panel title={t('linksTitle')} description={t('linksHint')}>
            {read.data.links.length === 0 ? (
              <EmptyNotice>{t('noLinks')}</EmptyNotice>
            ) : (
              <ul className="divide-y divide-border" data-testid="ordering-links">
                {read.data.links.map((link) => {
                  const name = t('choiceLabel', {
                    provider: providerName(link.provider),
                    mode: t(`modes.${link.mode}`),
                  });
                  return (
                    <li
                      key={link.id}
                      className="space-y-2 py-3 first:pt-0 last:pb-0"
                      data-testid={`ordering-link-${link.id}`}
                    >
                      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                        <span className="font-medium">{name}</span>
                        {isDormant(link) ? (
                          <Badge size="sm">{t('dormant')}</Badge>
                        ) : (
                          <Badge size="sm">{t('live')}</Badge>
                        )}
                      </div>
                      <p className="break-all text-sm text-foreground-muted">{link.externalRef}</p>
                      <p className="text-xs text-foreground-muted">
                        {link.reportsOrders ? t('reports') : t('reportsNothing')}{' '}
                        {t('since', {
                          when: format.dateTime(new Date(link.createdAt), { dateStyle: 'medium' }),
                        })}
                      </p>
                      <UnlinkForm
                        businessId={businessId}
                        linkId={link.id}
                        label={t('unlinkLabel', { name })}
                        csrfField={<CsrfField />}
                      />
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>

          <Panel title={t('formTitle')} description={t('formHint')}>
            {read.data.providers.length === 0 ? (
              <EmptyNotice>{t('noProviders')}</EmptyNotice>
            ) : linkableProviders(read.data).length === 0 ? (
              <EmptyNotice>{t('allLinked')}</EmptyNotice>
            ) : (
              <OrderingLinkForm
                // Remounted when what is offered changes, so a pair just linked is not still chosen.
                key={linkableProviders(read.data)
                  .map((provider) => `${provider.key}:${provider.modes.join(',')}`)
                  .join('|')}
                businessId={businessId}
                providers={linkableProviders(read.data)}
                csrfField={<CsrfField />}
              />
            )}
          </Panel>
        </>
      )}
    </>
  );
}
