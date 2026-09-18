/**
 * `/dating/safety` — the safety centre (P72).
 *
 * **No document defines a "safety centre"**; the phrase is in the P72 prompt
 * alone. So this page adds no behaviour: it is one place that explains and
 * links the safety tools that already exist — verification (P70), Share Date
 * (P69), Snooze and Incognito (P71), unmatch-and-report (P67), block and report
 * (P30/P38), and Review Before You Send (P71). PRD §12 q431 records the reading.
 * Anything it links is decided where it lives; nothing here is a control.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { VERIFICATION_DEEP_LINK } from '@jeiger/contracts';

import { DatingHeader } from '@/components/dating/dating-header';
import { isRefused, myVerification } from '@/lib/server/dating';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('dating.safety');
  return { title: t('title'), robots: { index: false, follow: false } };
}

const TOOLS = [
  { key: 'shareDate', href: '/events' },
  { key: 'snooze', href: '/dating/settings' },
  { key: 'incognito', href: '/dating/settings' },
  { key: 'unmatch', href: '/dating/matches' },
  { key: 'block', href: '/messages' },
  { key: 'review', href: '/messages' },
] as const;

export default async function SafetyPage(): Promise<React.JSX.Element> {
  const [t, signedIn] = await Promise.all([getTranslations('dating.safety'), hasSessionCookie()]);
  if (!signedIn) redirect(`/login?next=${encodeURIComponent('/dating/safety')}`);

  const verification = await myVerification();
  const status =
    verification === null || isRefused(verification)
      ? null
      : verification.photo.verified || verification.id.verified
        ? 'verified'
        : 'unverified';

  return (
    <>
      <DatingHeader title={t('title')} intro={t('intro')} current="/dating/safety" />

      <section
        aria-labelledby="verify-heading"
        className="flex flex-col gap-2 rounded-2xl border border-border p-4"
      >
        <h2 id="verify-heading" className="type-h3">
          {t('verify.heading')}
        </h2>
        <p className="type-body-sm">
          {status === null ? t('verify.explain') : t(`verify.${status}`)}
        </p>
        <Link href={VERIFICATION_DEEP_LINK} className="text-sm underline underline-offset-2">
          {t('verify.link')}
        </Link>
      </section>

      <ul className="grid gap-4 sm:grid-cols-2">
        {TOOLS.map((tool) => (
          <li key={tool.key} className="flex flex-col gap-2 rounded-2xl border border-border p-4">
            <h2 className="type-h3">{t(`${tool.key}.heading`)}</h2>
            <p className="type-body-sm text-foreground-muted">{t(`${tool.key}.explain`)}</p>
            <Link href={tool.href} className="text-sm underline underline-offset-2">
              {t(`${tool.key}.link`)}
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
