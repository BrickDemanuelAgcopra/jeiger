/**
 * Dashboard settings — the language it is drawn in, the data export, and the
 * way to the account's security screen.
 *
 * `permission: null`, so every member reaches it: the language is a personal
 * preference and the export is scoped read-by-read at the API, which means a
 * Manager's export has no team roster and a Billing Only member's has no
 * products. Neither is a decision this page makes.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel } from '@/components/panel';
import { LanguageSwitcher } from '@/components/shell/language-switcher';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings');
  return { title: t('title') };
}

export default async function SettingsPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const { businessId } = await params;
  const [mine, t, tApp, locale] = await Promise.all([
    membership(businessId),
    getTranslations('settings'),
    getTranslations('app'),
    getLocale(),
  ]);
  if (mine === undefined) notFound();

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      <Panel title={t('language')}>
        <LanguageSwitcher
          current={locale}
          csrf={<CsrfField />}
          label={t('language')}
          hint={t('languageHint')}
          submitLabel={tApp('save')}
          savedLabel={tApp('saved')}
        />
      </Panel>

      <Panel title={t('export')} description={t('exportHint')}>
        {/*
         * A plain link, because this is a download rather than a mutation — see
         * `app/api/export/route.ts`. A Server Action cannot produce a file
         * without a second round trip through a route handler, so it is one
         * round trip through a route handler.
         */}
        <Button asChild variant="secondary">
          <a href={`/api/export?businessId=${encodeURIComponent(businessId)}`} download>
            {t('exportDownload')}
          </a>
        </Button>
      </Panel>

      <Panel title={t('security')} description={t('securityHint')}>
        <Button asChild variant="ghost">
          <Link href={'/security' as Route}>{t('security')}</Link>
        </Button>
      </Panel>
    </>
  );
}
