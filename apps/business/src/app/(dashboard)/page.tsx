/**
 * The business picker — where a signed-in account lands.
 *
 * Three outcomes, and each is a different screen rather than a variation:
 *
 * - **One listing.** Redirect straight into it. A picker with one option is a
 *   page somebody has to click through every time they open the dashboard.
 * - **Several.** The list, with what each one is and where. This is the chain
 *   case feature map §27 is about, and the same data the location switcher
 *   uses.
 * - **None.** Onboarding (`BIZ-2`): add a listing or claim one. Not an empty
 *   table — "you have no businesses" with nothing to do about it is the worst
 *   version of a first run.
 *
 * TASK-269 (owner, 2026-12-05: "Terribly stale"): the none case is a real
 * getting-started home (`components/home/business-home.tsx`) — a hero with
 * one primary action, three steps, what is in progress, and the other things
 * the dashboard runs offered rather than reported absent.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge, Button, Card, CardContent, Icon } from '@jeiger/ui';

import { GettingStarted, InProgress, MoreWays } from '@/components/home/business-home';
import { GroupList } from '@/components/groups/group-list';
import { NetworkList } from '@/components/networks/network-list';
import { OrganizationList } from '@/components/organizations/organization-list';
import { badgeKeysOf, placeLabel } from '@/lib/membership';
import { ONBOARDING_PATH } from '@/lib/routes';
import { mySubmissions } from '@/lib/server/business';
import { myGroups } from '@/lib/server/groups';
import { memberships } from '@/lib/server/memberships';
import { myNetworks } from '@/lib/server/networks';
import { myOrganizations } from '@/lib/server/organizations';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('picker');
  return { title: t('title') };
}

export default async function PickerPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [mine, groups, networks, organizations, submissions, t, params] = await Promise.all([
    memberships(),
    myGroups(),
    myNetworks(),
    myOrganizations(),
    mySubmissions(),
    getTranslations(),
    searchParams,
  ]);
  // What the In progress buttons came back with — a closed list, nothing echoed.
  const outcome =
    params['withdrawn'] === '1'
      ? t('submissionRow.withdrawn')
      : params['withdrawn'] === '0'
        ? t('submissionRow.withdrawFailed')
        : params['resent'] === '1'
          ? t('submissionRow.resent')
          : params['resent'] === '0'
            ? t('submissionRow.resendFailed')
            : null;
  const notice = outcome === null ? null : <output className="block text-sm">{outcome}</output>;

  // One listing and no group is not a choice. `redirect` throws, so nothing
  // below runs. An organizer who also runs a group has two places to go (P51),
  // and so does a Network Admin (P100f), and anybody in an organization (P101e).
  if (
    mine.length === 1 &&
    mine[0] !== undefined &&
    groups.length === 0 &&
    networks.length === 0 &&
    organizations.length === 0
  ) {
    redirect(`/b/${mine[0].id}`);
  }

  const pending = submissions.ok ? submissions.data.items : [];
  const others = (
    <>
      {groups.length > 0 ? <GroupList groups={groups} /> : null}
      {networks.length > 0 ? <NetworkList networks={networks} /> : null}
      {organizations.length > 0 ? <OrganizationList organizations={organizations} /> : null}
      <MoreWays
        group={groups.length === 0}
        network={networks.length === 0}
        organization={organizations.length === 0}
      />
    </>
  );

  // TASK-269: an account with no listing gets the getting-started home.
  if (mine.length === 0) {
    return (
      <main id="main" className="mx-auto w-full max-w-5xl space-y-10 px-4 py-10">
        {notice}
        <InProgress submissions={pending} />
        <GettingStarted />
        {others}
        <p className="text-sm text-foreground-muted">
          <Link className="underline underline-offset-2" href={ONBOARDING_PATH as Route}>
            {t('picker.submissions')}
          </Link>
        </p>
      </main>
    );
  }

  return (
    <main id="main" className="mx-auto w-full max-w-5xl space-y-10 px-4 py-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="type-h2">{t('picker.title')}</h1>
          <p className="text-foreground-muted">{t('picker.subtitle')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild>
            <Link href={`${ONBOARDING_PATH}/add` as Route}>
              <Icon name="plus" />
              {t('picker.add')}
            </Link>
          </Button>
          <Button asChild variant="secondary">
            <Link href={`${ONBOARDING_PATH}/claim` as Route}>{t('picker.claim')}</Link>
          </Button>
        </div>
      </div>

      {notice}
      <InProgress submissions={pending} />

      <ul className="grid gap-4 md:grid-cols-2">
        {mine.map((entry) => {
          const place = placeLabel(entry);
          return (
            <li key={entry.id}>
              <Card variant="glass" className="h-full">
                <CardContent className="flex h-full flex-col gap-4 py-5">
                  <div className="flex items-start gap-3">
                    <span
                      aria-hidden
                      className="flex size-10 shrink-0 items-center justify-center rounded-full bg-brand-soft text-brand"
                    >
                      <Icon name="store" className="size-5" />
                    </span>
                    <div className="min-w-0 space-y-1">
                      <Link
                        href={`/b/${entry.id}` as Route}
                        className="type-h4 text-link underline underline-offset-2"
                      >
                        {entry.name}
                      </Link>
                      {place.length === 0 ? null : (
                        <p className="text-sm text-foreground-muted">{place}</p>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge size="sm" tone={statusTone(entry.status)}>
                      {t(`status.${entry.status}`)}
                    </Badge>
                    {badgeKeysOf(entry).map((key) => (
                      <Badge key={key} size="sm" tone="neutral">
                        {t(`badges.${key}`)}
                      </Badge>
                    ))}
                  </div>
                  {/*
                   * The role keys, not a friendly title. Somebody who cannot
                   * find a section needs to see which grant they are holding
                   * here, and a support screenshot of this card answers "what
                   * were they?" without anyone having to ask.
                   */}
                  <div className="mt-auto flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap gap-1.5">
                      {entry.roles.map((role) => (
                        <Badge key={role} mono size="sm" tone="neutral">
                          {role}
                        </Badge>
                      ))}
                    </div>
                    <Button asChild size="sm" variant="secondary">
                      <Link
                        href={`/b/${entry.id}` as Route}
                        aria-label={t('home.openNamed', { name: entry.name })}
                      >
                        {t('home.open')}
                      </Link>
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ul>

      {others}

      <p className="text-sm text-foreground-muted">
        <Link className="underline underline-offset-2" href={ONBOARDING_PATH as Route}>
          {t('picker.submissions')}
        </Link>
      </p>
    </main>
  );
}

/** A listing's status as a colour people already read: live green, waiting amber. */
function statusTone(status: string): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status === 'published') return 'success';
  if (status === 'pending' || status === 'draft') return 'warning';
  if (status === 'rejected' || status === 'suspended') return 'danger';
  return 'neutral';
}
