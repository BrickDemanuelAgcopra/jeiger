/**
 * `/survey/thanks` — where an answered survey lands (`REV-3`).
 *
 * The answer spent the link, so `/survey?t=` would now say "already answered".
 * This says thank you instead, and it **reads nothing and carries no token**:
 * no query, no API call, nothing to leak. That makes it safe to reload,
 * bookmark, screenshot or forward, and it shows nobody anything they did not
 * just do — the P53 landing-page shape, with even less on it, because a survey
 * has no state worth reporting back.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('surveys');
  return { title: t('thanks.heading'), robots: { index: false, follow: false } };
}

export default async function SurveyThanksPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('surveys.thanks');

  return (
    <div className="flex max-w-xl flex-col gap-4" data-testid="survey-thanks">
      {/* An implicit polite live region, for a screen reader arriving here. */}
      <output className="contents">
        <h1 className="type-h1">{t('heading')}</h1>
        <p className="text-sm">{t('body')}</p>
      </output>
      <Link href="/" className="text-sm underline underline-offset-4">
        JEIGER
      </Link>
    </div>
  );
}
