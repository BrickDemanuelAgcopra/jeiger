/**
 * `/pay/done` — where a pay link lands once Stripe has the card (P77 ·
 * TASK-077b · `CS-8`). It reads nothing and carries no token (P53): the share
 * is paid when the API hears so from Stripe, and the receipt is the email the
 * API sends then.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settlements.pay');
  return { title: t('doneTitle'), robots: { index: false, follow: false } };
}

export default async function PayDonePage(): Promise<React.JSX.Element> {
  const t = await getTranslations('settlements.pay');
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <h1 className="type-h1">{t('doneTitle')}</h1>
      <output className="block type-body" data-testid="pay-done">
        {t('doneBody')}
      </output>
    </div>
  );
}
