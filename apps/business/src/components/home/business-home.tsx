/**
 * The business dashboard's home (TASK-269, `BIZ-2`).
 *
 * The owner, 2026-12-05, of the old one — a heading and three panels each
 * saying "You do not…": "Terribly stale". What it replaced it with follows
 * the platforms merchants already know (PRD §12 q1489):
 *
 * - **One clear first action, said as an outcome** (Shopify's and Square's
 *   setup guides, NN/g's empty-state guidance): "Get your business found on
 *   JEIGER", with Add as the primary button and Claim beside it.
 * - **How it works in three steps, no more** (Shopify keeps onboarding under
 *   five): add it, set it up while it is reviewed, it goes live — which is
 *   exactly what TASK-266 made true.
 * - **What is already in progress** above everything else, so somebody who
 *   added a business yesterday is taken back to it rather than asked again.
 * - **The other things the dashboard runs as offers, not as absences**: a
 *   group, a Pro Network, an organization, each with one line saying what it
 *   is for — never "You do not run any groups yet."
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import { Badge, Button, Card, CardContent, Icon, type IconName } from '@jeiger/ui';

import { NEW_GROUP_PATH } from '@/lib/group-nav';
import { NEW_NETWORK_PATH } from '@/lib/network-nav';
import { NEW_ORGANIZATION_PATH } from '@/lib/organization-nav';
import { ONBOARDING_PATH } from '@/lib/routes';
import type { SubmissionView } from '@/lib/server/business';
import { resendSubmissionLinkAction, withdrawSubmissionAction } from '@/actions/submission.actions';
import { CsrfField } from '@/components/csrf-field';
import { submissionEmailOf, submissionNameOf } from '@/lib/submission-row';

/** The hero and the three steps, for an account with no listing yet. */
export async function GettingStarted(): Promise<React.JSX.Element> {
  const t = await getTranslations('home');
  const steps: readonly { icon: IconName; title: string; body: string }[] = [
    { icon: 'store', title: t('steps.add.title'), body: t('steps.add.body') },
    { icon: 'camera', title: t('steps.setup.title'), body: t('steps.setup.body') },
    { icon: 'circle-check', title: t('steps.live.title'), body: t('steps.live.body') },
  ];

  return (
    <>
      <Card variant="glass">
        <CardContent className="space-y-5 py-8 sm:px-8">
          <p className="type-label text-brand">{t('eyebrow')}</p>
          <div className="space-y-3">
            <h1 className="type-h1 max-w-2xl">{t('heroTitle')}</h1>
            <p className="max-w-2xl text-foreground-muted">{t('heroBody')}</p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Button asChild size="lg">
              <Link href={`${ONBOARDING_PATH}/add` as Route}>
                <Icon name="plus" />
                {t('add')}
              </Link>
            </Button>
            <Button asChild size="lg" variant="secondary">
              <Link href={`${ONBOARDING_PATH}/claim` as Route}>
                <Icon name="search" />
                {t('claim')}
              </Link>
            </Button>
          </div>
          <p className="text-sm text-foreground-muted">{t('claimHint')}</p>
        </CardContent>
      </Card>

      <section aria-labelledby="how-it-works" className="space-y-4">
        <h2 id="how-it-works" className="type-h3">
          {t('howTitle')}
        </h2>
        <ol className="grid gap-4 md:grid-cols-3">
          {steps.map((step, index) => (
            <li key={step.icon}>
              <Card variant="glass" className="h-full">
                <CardContent className="space-y-3 py-6">
                  <div className="flex items-center gap-3">
                    <span
                      aria-hidden
                      className="flex size-10 shrink-0 items-center justify-center rounded-full bg-brand-soft text-brand"
                    >
                      <Icon name={step.icon} className="size-5" />
                    </span>
                    <span className="type-label text-foreground-muted">
                      {t('stepNumber', { number: index + 1 })}
                    </span>
                  </div>
                  <h3 className="type-title">{step.title}</h3>
                  <p className="text-sm text-foreground-muted">{step.body}</p>
                </CardContent>
              </Card>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}

/** The address inside "Open the link we sent to …". */
function emphasised(chunks: React.ReactNode): React.JSX.Element {
  return <strong className="break-all text-foreground">{chunks}</strong>;
}

/** Adds and claims still being decided, newest first, each a way back in. */
export async function InProgress({
  submissions,
}: {
  readonly submissions: readonly SubmissionView[];
}): Promise<React.JSX.Element | null> {
  const open = submissions
    .filter(
      (item) =>
        (item.kind === 'add' || item.kind === 'claim') &&
        (item.status === 'pending' || item.status === 'needs_info'),
    )
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (open.length === 0) return null;

  const [t, tRow] = await Promise.all([getTranslations('home'), getTranslations('submissionRow')]);

  return (
    <section aria-labelledby="in-progress" className="space-y-4">
      <h2 id="in-progress" className="type-h3">
        {t('inProgressTitle')}
      </h2>
      <ul className="space-y-3">
        {open.map((item) => {
          const awaitingEmail = (item.emailVerifiedAt ?? null) === null;
          const email = submissionEmailOf(item.payload);
          const hasListing = item.kind === 'add' && item.businessId !== null;
          const href = hasListing ? `/b/${item.businessId}` : ONBOARDING_PATH;
          return (
            <li key={item.id}>
              <Card variant="glass">
                <CardContent className="space-y-4 py-4">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0 space-y-1">
                      <p className="type-title">
                        {submissionNameOf(item.payload) ?? tRow('unnamed')}
                      </p>
                      <p className="text-sm text-foreground-muted">
                        {item.status === 'needs_info'
                          ? t('needsInfo')
                          : awaitingEmail
                            ? email === undefined
                              ? t('awaitingEmail')
                              : t.rich('awaitingEmailTo', { email, strong: emphasised })
                            : t('inReview')}
                      </p>
                    </div>
                    <Badge size="sm" tone={item.status === 'needs_info' ? 'danger' : 'warning'}>
                      {tRow(`status.${item.status}`)}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button asChild size="sm">
                      <Link href={href as Route}>
                        {hasListing ? t('continueSetup') : t('viewSubmission')}
                      </Link>
                    </Button>
                    {item.status === 'pending' && awaitingEmail ? (
                      <form action={resendSubmissionLinkAction}>
                        <CsrfField />
                        <input type="hidden" name="submissionId" value={item.id} />
                        <input type="hidden" name="from" value="home" />
                        <Button type="submit" size="sm" variant="secondary">
                          {tRow('resend')}
                        </Button>
                      </form>
                    ) : null}
                    <form action={withdrawSubmissionAction}>
                      <CsrfField />
                      <input type="hidden" name="submissionId" value={item.id} />
                      <input type="hidden" name="from" value="home" />
                      <Button type="submit" size="sm" variant="ghost">
                        {tRow('withdraw')}
                      </Button>
                    </form>
                  </div>
                  <p className="text-xs text-foreground-muted">{tRow('withdrawHint')}</p>
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * The other things the dashboard runs, offered rather than reported absent.
 * Only the ones the account does not have yet: the lists draw the rest.
 */
export async function MoreWays({
  group,
  network,
  organization,
}: {
  readonly group: boolean;
  readonly network: boolean;
  readonly organization: boolean;
}): Promise<React.JSX.Element | null> {
  const [t, tGroups, tNetworks, tOrganizations] = await Promise.all([
    getTranslations('home'),
    getTranslations('groups'),
    getTranslations('networks'),
    getTranslations('organizations'),
  ]);
  const offers: readonly {
    key: string;
    icon: IconName;
    body: string;
    cta: string;
    href: string;
  }[] = [
    ...(group
      ? [
          {
            key: 'group',
            icon: 'users' as const,
            body: t('more.group'),
            cta: tGroups('picker.create'),
            href: NEW_GROUP_PATH,
          },
        ]
      : []),
    ...(network
      ? [
          {
            key: 'network',
            icon: 'sparkles' as const,
            body: t('more.network'),
            cta: tNetworks('picker.create'),
            href: NEW_NETWORK_PATH,
          },
        ]
      : []),
    ...(organization
      ? [
          {
            key: 'organization',
            icon: 'building-2' as const,
            body: t('more.organization'),
            cta: tOrganizations('picker.create'),
            href: NEW_ORGANIZATION_PATH,
          },
        ]
      : []),
  ];
  if (offers.length === 0) return null;

  return (
    <section aria-labelledby="more-ways" className="space-y-4">
      <h2 id="more-ways" className="type-h3">
        {t('moreTitle')}
      </h2>
      <ul className="grid gap-4 md:grid-cols-3">
        {offers.map((offer) => (
          <li key={offer.key}>
            <Card variant="glass" className="h-full">
              <CardContent className="flex h-full flex-col gap-3 py-6">
                <span
                  aria-hidden
                  className="flex size-10 items-center justify-center rounded-full bg-uv-soft text-uv"
                >
                  <Icon name={offer.icon} className="size-5" />
                </span>
                <p className="flex-1 text-sm text-foreground-muted">{offer.body}</p>
                <Button asChild size="sm" variant="secondary" className="self-start">
                  <Link href={offer.href as Route} prefetch={false}>
                    {offer.cta}
                  </Link>
                </Button>
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  );
}
