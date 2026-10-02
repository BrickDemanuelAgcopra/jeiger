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
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge, Button, Card, CardContent } from '@jeiger/ui';

import { GroupList } from '@/components/groups/group-list';
import { NetworkList } from '@/components/networks/network-list';
import { OrganizationList } from '@/components/organizations/organization-list';
import { badgeKeysOf, placeLabel } from '@/lib/membership';
import { ONBOARDING_PATH } from '@/lib/routes';
import { myGroups } from '@/lib/server/groups';
import { memberships } from '@/lib/server/memberships';
import { myNetworks } from '@/lib/server/networks';
import { myOrganizations } from '@/lib/server/organizations';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('picker');
  return { title: t('title') };
}

export default async function PickerPage(): Promise<React.JSX.Element> {
  const [mine, groups, networks, organizations, t] = await Promise.all([
    memberships(),
    myGroups(),
    myNetworks(),
    myOrganizations(),
    getTranslations(),
  ]);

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

  if (mine.length === 0) {
    return (
      <main id="main" className="mx-auto w-full max-w-3xl space-y-6 px-4 py-12">
        <div className="space-y-2">
          <h1 className="type-h2">{t('picker.emptyTitle')}</h1>
          <p className="max-w-2xl text-foreground-muted">{t('picker.emptyBody')}</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Button asChild>
            <Link href={`${ONBOARDING_PATH}/add` as Route}>{t('picker.add')}</Link>
          </Button>
          <Button asChild variant="secondary">
            <Link href={`${ONBOARDING_PATH}/claim` as Route}>{t('picker.claim')}</Link>
          </Button>
          <Button asChild variant="ghost">
            <Link href={ONBOARDING_PATH as Route}>{t('picker.submissions')}</Link>
          </Button>
        </div>
        <GroupList groups={groups} />
        <NetworkList networks={networks} />
        <OrganizationList organizations={organizations} />
      </main>
    );
  }

  return (
    <main id="main" className="mx-auto w-full max-w-3xl space-y-6 px-4 py-12">
      <div className="space-y-1">
        <h1 className="type-h2">{t('picker.title')}</h1>
        <p className="text-foreground-muted">{t('picker.subtitle')}</p>
      </div>

      <ul className="space-y-3">
        {mine.map((entry) => {
          const place = placeLabel(entry);
          return (
            <li key={entry.id}>
              <Card variant="outline">
                <CardContent className="flex flex-wrap items-center justify-between gap-4 py-4">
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
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <Badge size="sm">{t(`status.${entry.status}`)}</Badge>
                      {badgeKeysOf(entry).map((key) => (
                        <Badge key={key} size="sm" tone="neutral">
                          {t(`badges.${key}`)}
                        </Badge>
                      ))}
                    </div>
                  </div>
                  {/*
                   * The role keys, not a friendly title. Somebody who cannot
                   * find a section needs to see which grant they are holding
                   * here, and a support screenshot of this card answers "what
                   * were they?" without anyone having to ask.
                   */}
                  <div className="flex shrink-0 flex-wrap gap-1.5">
                    {entry.roles.map((role) => (
                      <Badge key={role} mono size="sm" tone="neutral">
                        {role}
                      </Badge>
                    ))}
                  </div>
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ul>

      <GroupList groups={groups} />
      <NetworkList networks={networks} />
      <OrganizationList organizations={organizations} />

      <div className="flex flex-wrap gap-3 border-t border-border pt-6">
        <Button asChild variant="secondary">
          <Link href={`${ONBOARDING_PATH}/add` as Route}>{t('picker.add')}</Link>
        </Button>
        <Button asChild variant="ghost">
          <Link href={ONBOARDING_PATH as Route}>{t('picker.submissions')}</Link>
        </Button>
      </div>
    </main>
  );
}
