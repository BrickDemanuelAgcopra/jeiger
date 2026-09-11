/**
 * `/i/:eventId` — an invitation link (PDD §12, feature map §12).
 *
 * ## A placeholder, and it reads nothing
 *
 * The invitation form is `EVT`/`CS-*`'s and belongs to P53, which builds both
 * halves: `GET /i/:eventId?t=` and the approve / reject / counter form bound to
 * the token and the participant id. This route exists now because the **link**
 * exists now — `AUTH_LINK_PATHS`-shaped URLs are minted by P52's send step and
 * claimed by the universal-link association this app already serves, and a
 * claimed path that 404s is worse than one that explains itself.
 *
 * It deliberately does not redeem the token, or even look at it. The token is
 * single-use: reading it here to show a preview would spend it, and the person
 * would arrive at P53's form with a link that no longer works.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('invitation');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

export default async function InvitationPage({
  params,
}: {
  readonly params: Promise<{ eventId: string }>;
}): Promise<React.JSX.Element> {
  const [{ eventId }, t] = await Promise.all([params, getTranslations('invitation')]);

  return (
    <div className="flex max-w-xl flex-col gap-4">
      <h1 className="type-h1">{t('heading')}</h1>
      <p className="type-body-sm text-foreground-muted">{t('comingSoon')}</p>
      <p className="type-caption text-foreground-subtle">{t('reference', { id: eventId })}</p>
      <Button asChild variant="secondary" className="self-start">
        <Link href="/">{t('backToFeed')}</Link>
      </Button>
    </div>
  );
}
