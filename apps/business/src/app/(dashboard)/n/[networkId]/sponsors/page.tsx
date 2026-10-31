/**
 * A Pro Network's Sponsors screen (P100i · `NET-1` over P100b's routes;
 * feature map §25 row 5 "Sponsors (group / network / global)", §27 row 2).
 *
 * The group's screen (P82b) over the network: `permission.network.manage` at
 * the network, one editor, one `/admin/sponsors` queue. A sponsor ships
 * `pending` and shows nobody until an administrator approves it, editing what
 * was approved returns it to the queue, and the logo is one of the
 * **network's own** photos — all said on the screen before the save.
 *
 * ## Two plans, and the screen names neither
 *
 * Adding or editing asks `can('sponsors')` **for the network** (the API's
 * `@Requires('sponsors')`): with `organizer_plan_holder` on, that is the
 * network's **founder**'s plan, the one visitors see sponsors through (q917,
 * ADR-177); off, the caller's own. This page cannot read the founder's plan
 * directly, so for what visitors see it reads its effect: the network's own
 * detail carries the sponsors a visitor sees, and approved sponsors that are
 * not among them mean the founder's plan does not show them. Removing and
 * reordering are never gated.
 *
 * `?sponsor=<id>` edits, checked against this network's sponsors rather than
 * echoed back.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { gateOutcome } from '@jeiger/contracts';

import { glassFrames } from '@jeiger/ui';

import { glassAs } from '@/components/glass';
import { CsrfField } from '@/components/csrf-field';
import {
  SponsorEditor,
  SponsorRowActions,
  SponsorStatusBadge,
} from '@/components/groups/branding-forms';
import { gateNetwork } from '@/components/networks/network-gate';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { networkConsolePath } from '@/lib/network-nav';
import { canForNetwork } from '@/lib/server/can';
import { toPhotoOptions } from '@/lib/server/media';
import { networkDetail, networkGallery, networkSponsorsOf } from '@/lib/server/networks';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('networks.sponsors');
  return { title: t('title') };
}

export default async function NetworkSponsorsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ networkId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const { networkId } = await params;
  const gate = await gateNetwork(networkId, 'permission.network.manage');
  if (!gate.ok) return gate.page;

  const [query, t, sponsors, detail, photos, decision] = await Promise.all([
    searchParams,
    getTranslations('networks.sponsors'),
    networkSponsorsOf(networkId),
    networkDetail(networkId),
    networkGallery(networkId),
    canForNetwork(networkId, 'sponsors'),
  ]);

  const owner = { type: 'network', id: networkId } as const;
  const options = photos.ok ? toPhotoOptions(photos.data) : [];
  const wanted = typeof query['sponsor'] === 'string' ? query['sponsor'] : undefined;
  const editing = sponsors.ok ? sponsors.data.find((sponsor) => sponsor.id === wanted) : undefined;
  const ids = sponsors.ok ? sponsors.data.map((sponsor) => sponsor.id) : [];
  const path = networkConsolePath(networkId, 'sponsors');

  // Approved here and absent from what a visitor reads: the founder's plan (q917).
  const shown = new Set(detail.ok ? detail.data.sponsors.map((sponsor) => sponsor.id) : []);
  const hiddenByPlan =
    detail.ok &&
    sponsors.ok &&
    sponsors.data.some((sponsor) => sponsor.status === 'approved' && !shown.has(sponsor.id));

  const outcome = gateOutcome(decision);

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      {hiddenByPlan ? (
        <p
          className={glassAs(glassFrames.strip, 'block px-3 py-2 text-sm text-foreground-muted')}
          data-testid="network-sponsors-hidden"
        >
          {t('notShown')}
        </p>
      ) : null}

      <Panel title={editing === undefined ? t('new') : t('editing')}>
        {outcome === 'allow' ? (
          <>
            <SponsorEditor
              owner={owner}
              csrfField={<CsrfField />}
              photos={options}
              {...(editing === undefined ? {} : { sponsor: editing })}
            />
            {editing === undefined ? null : (
              <p className="mt-3 text-sm">
                <Link href={path} className="underline underline-offset-4">
                  {t('cancel')}
                </Link>
              </p>
            )}
          </>
        ) : (
          <p className="text-sm text-foreground-muted" data-testid="network-sponsors-refused">
            {/* Worded by can()'s outcome, never by a plan name (PRD §5.3). */}
            {outcome === 'upgrade' ? t('notIncluded') : t('unavailable')}
          </p>
        )}
      </Panel>

      <Panel title={t('list')}>
        {!sponsors.ok ? (
          <ReadNotice reason={sponsors.reason} />
        ) : sponsors.data.length === 0 ? (
          <EmptyNotice>{t('empty')}</EmptyNotice>
        ) : (
          <ul className="space-y-4" data-testid="network-sponsors">
            {sponsors.data.map((sponsor) => (
              <li
                key={sponsor.id}
                className="space-y-2 rounded-md border border-border p-4"
                data-testid={`network-sponsor-${sponsor.id}`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="type-title-sm flex-1">{sponsor.name}</h3>
                  <SponsorStatusBadge ownerType="network" status={sponsor.status} />
                </div>

                {sponsor.url === null ? null : (
                  <p className="text-sm break-all text-foreground-muted">{sponsor.url}</p>
                )}

                {sponsor.decisionNote === null ? null : (
                  <p className="text-sm">
                    <span className="text-foreground-muted">{t('decisionNote')}: </span>
                    {sponsor.decisionNote}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-3">
                  {outcome === 'allow' ? (
                    <Link
                      href={`${path}?sponsor=${encodeURIComponent(sponsor.id)}`}
                      className="text-sm underline underline-offset-4"
                    >
                      {t('edit')}
                    </Link>
                  ) : null}
                  <SponsorRowActions
                    owner={owner}
                    csrfField={<CsrfField />}
                    sponsorId={sponsor.id}
                    sponsorIds={ids}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
