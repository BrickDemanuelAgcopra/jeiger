/**
 * `/for-business` — where a merchant starts (TASK-252 · PRD §12 q1480; `AUTH-1`, `BIZ-2`).
 *
 * Business sign-up lives on the dashboard's own origin (q1305) and one JEIGER
 * account serves both sites (q1306), so this page only points the way: create a
 * business account, sign in to the dashboard with the account you already have,
 * suggest a listing, or claim one from its page. The footer links it on every
 * page and the phone app opens it in the browser.
 *
 * Public (`lib/routes.ts`): it is read before anybody has an account. The
 * dashboard's origin is `BUSINESS_SITE_URL`, read at request time; unset (a
 * local run without it), the two dashboard links are left out rather than
 * pointed somewhere wrong.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { connection } from 'next/server';
import { getTranslations } from 'next-intl/server';

import { glassPanel } from '@/lib/glass';
import { businessSiteUrl } from '@/lib/server/env';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('forBusinessPage');
  return { title: t('title'), description: t('intro') };
}

const LINK = 'font-medium underline underline-offset-4';

export default async function ForBusinessPage(): Promise<React.JSX.Element> {
  // Per request, never prerendered: `next build` runs without
  // `BUSINESS_SITE_URL`, and a page baked then would never show the
  // dashboard links (the `.well-known` routes' reason).
  await connection();
  const t = await getTranslations('forBusinessPage');
  const dashboard = businessSiteUrl();

  return (
    <article
      className={glassPanel('mx-auto flex max-w-3xl flex-col gap-6 p-6 sm:p-8')}
      data-slot="for-business-page"
    >
      <h1 className="type-h1">{t('title')}</h1>
      <p>{t('intro')}</p>

      {dashboard === undefined ? null : (
        <>
          <section className="flex flex-col gap-2" data-slot="for-business-signup">
            <h2 className="type-h3">{t('signupHeading')}</h2>
            <p className="text-foreground-muted">{t('signupBody')}</p>
            <p>
              <a href={`${dashboard}/signup`} className={LINK}>
                {t('signupLink')}
              </a>
            </p>
          </section>
          <section className="flex flex-col gap-2" data-slot="for-business-signin">
            <h2 className="type-h3">{t('signinHeading')}</h2>
            <p className="text-foreground-muted">{t('signinBody')}</p>
            <p>
              <a href={`${dashboard}/login`} className={LINK}>
                {t('signinLink')}
              </a>
            </p>
          </section>
        </>
      )}

      <section className="flex flex-col gap-2" data-slot="for-business-add">
        <h2 className="type-h3">{t('addHeading')}</h2>
        <p className="text-foreground-muted">{t('addBody')}</p>
        <p>
          <Link href="/biz/add" className={LINK}>
            {t('addLink')}
          </Link>
        </p>
      </section>

      <section className="flex flex-col gap-2" data-slot="for-business-claim">
        <h2 className="type-h3">{t('claimHeading')}</h2>
        <p className="text-foreground-muted">{t('claimBody')}</p>
      </section>
    </article>
  );
}
