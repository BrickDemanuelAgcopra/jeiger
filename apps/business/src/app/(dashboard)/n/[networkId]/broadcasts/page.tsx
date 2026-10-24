/**
 * A Pro Network's broadcasts — §27's "cross-group messaging", §32's "network
 * broadcast" (P100i · `NET-1`, `NOT-1` over P100b's `network` subject).
 *
 * `permission.group.broadcast` **at the network**, the key
 * `NetworkBroadcastAudience.mayBroadcast` asks — the Network Admin role
 * carries it; a member group's organizers hold it at their group and reach
 * their group alone. The audience is every active member of the network's
 * active, approved groups, **each person once** (q690), counted by the API's
 * preview; there is no picked segment, because the console has no network-wide
 * directory to pick from (q939). A targeted network send is a **saved
 * segment** (P100k), offered with `broadcast_segments` on for the viewer.
 *
 * Only an **approved** network can be addressed: the API answers a pending,
 * suspended or closed one as no such subject. So for any other status the
 * page says why and reads nothing. With `organizer_broadcasts` off here
 * (`rules.open`), the composer and the download are a sentence and the history
 * stays — the switch stops new broadcasts, it does not hide what went.
 */

import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { IdSchema } from '@jeiger/contracts';

import { glassFrames } from '@jeiger/ui';

import { glassAs } from '@/components/glass';
import { CsrfField } from '@/components/csrf-field';
import { BroadcastCampaigns } from '@/components/groups/broadcast-campaigns';
import { BroadcastComposer } from '@/components/groups/broadcast-composer';
import { gateNetwork } from '@/components/networks/network-gate';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { BROADCAST_SENT_PARAM, membersExportHref } from '@/lib/broadcast-form';
import { segmentsPath } from '@/lib/segment-form';
import { myFlagsOf } from '@/lib/server/flags';
import { composerSegments } from '@/lib/server/segments';
import { broadcastRules, broadcastsOf, membersAudienceCount } from '@/lib/server/broadcasts';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('networks.broadcasts');
  return { title: t('title') };
}

export default async function NetworkBroadcastsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ networkId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ networkId }, query] = await Promise.all([params, searchParams]);
  const gate = await gateNetwork(networkId, 'permission.group.broadcast');
  if (!gate.ok) return gate.page;

  const t = await getTranslations('networks.broadcasts');
  if (gate.network.status !== 'approved') {
    return (
      <>
        <PageHeader title={t('title')} description={t('subtitle')} />
        <p className="text-sm text-foreground-muted" data-testid="broadcasts-not-approved">
          {t('notApproved')}
        </p>
      </>
    );
  }

  const subject = { type: 'network', id: networkId } as const;
  const [locale, rules, history] = await Promise.all([
    getLocale(),
    broadcastRules(),
    broadcastsOf(subject),
  ]);
  const open = rules.ok && rules.data.open;
  const [memberCount, segments] = open
    ? await Promise.all([
        membersAudienceCount(subject),
        myFlagsOf(['broadcast_segments']).then(async (flags) =>
          flags.broadcast_segments ? composerSegments(subject) : undefined,
        ),
      ])
    : [null, undefined];

  const sentRaw = query[BROADCAST_SENT_PARAM];
  const sent =
    typeof sentRaw === 'string' && IdSchema.safeParse(sentRaw).success ? sentRaw : undefined;

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      {sent === undefined ? null : (
        <output
          className={glassAs(glassFrames.strip, 'block px-3 py-2 text-sm')}
          data-testid="broadcast-sent"
        >
          {t('sent')}
        </output>
      )}

      <Panel title={t('compose')}>
        {!rules.ok ? (
          <ReadNotice reason={rules.reason} />
        ) : open ? (
          <BroadcastComposer
            subject={subject}
            csrfField={<CsrfField />}
            rules={rules.data}
            memberCount={memberCount}
            segments={segments}
            segmentsHref={segmentsPath(subject)}
          />
        ) : (
          <p className="text-sm text-foreground-muted" data-testid="broadcasts-off">
            {t('off')}
          </p>
        )}
      </Panel>

      <Panel title={t('history')}>
        {history.ok ? (
          <BroadcastCampaigns
            subjectType="network"
            items={history.data.items}
            locale={locale}
            highlight={sent}
          />
        ) : (
          <ReadNotice reason={history.reason} />
        )}
      </Panel>

      {open ? (
        <Panel title={t('export')} description={t('exportHint')}>
          {/* A plain anchor: a download is a GET the browser saves. */}
          <a
            href={membersExportHref(subject)}
            download
            className="text-sm font-medium underline"
            data-testid="broadcast-export-members"
          >
            {t('exportMembers')}
          </a>
        </Panel>
      ) : null}
    </>
  );
}
