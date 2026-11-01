/**
 * `/support` — how to reach JEIGER for help (owner, 2026-11-01).
 *
 * Public (`lib/routes.ts`): somebody who cannot sign in is the person most
 * likely to need it, and Canva's app review asks for a support address any
 * reviewer can open. A signed-in member is pointed at `/settings/support`,
 * where a request is filed and its status read (TASK-092i); the mailbox is for
 * everything else.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { glassPanel } from '@/lib/glass';

const SUPPORT_EMAIL = 'support@jeiger.com';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('supportPage');
  return { title: t('title'), description: t('intro') };
}

export default async function SupportPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('supportPage');
  return (
    <article
      className={glassPanel('mx-auto flex max-w-3xl flex-col gap-6 p-6 sm:p-8')}
      data-slot="support-page"
    >
      <h1 className="type-h1">{t('title')}</h1>
      <p>{t('intro')}</p>
      <p>
        {t('emailLead')}{' '}
        <a href={`mailto:${SUPPORT_EMAIL}`} className="underline-offset-4 hover:underline">
          {SUPPORT_EMAIL}
        </a>
      </p>
      <p>
        {t('membersLead')}{' '}
        <Link href="/settings/support" className="underline-offset-4 hover:underline">
          {t('membersLink')}
        </Link>
      </p>
      <p className="text-sm text-foreground-muted">{t('canva')}</p>
    </article>
  );
}
