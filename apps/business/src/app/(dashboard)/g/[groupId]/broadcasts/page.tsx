/**
 * Broadcasts — tell the group's members something (`NOT-1`, `SOC-4`; P88d ·
 * TASK-088d over P88a's API; feature map §32 "Organizer broadcasts", §10).
 *
 * `permission.group.broadcast` at this group, the key the API's
 * `GroupBroadcastAudience.mayBroadcast` asks — held by the Primary, Co- and
 * Assistant Organizer and a Network Admin in the shipped catalogue, which
 * `group-nav.test.ts` derives rather than lists (q693). A group answers one
 * rule audience, every **active** member, and a picked segment of them.
 *
 * `organizer_broadcasts` ships off. With it off here (`rules.open`) the
 * composer and the download are replaced by a sentence and the history stays:
 * the switch stops new broadcasts, it does not hide what went.
 */

import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { IdSchema } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { BroadcastCampaigns } from '@/components/groups/broadcast-campaigns';
import { GroupBroadcastComposer } from '@/components/groups/broadcast-composer';
import { gateGroup } from '@/components/groups/group-gate';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { GROUP_BROADCAST_SENT_PARAM, groupMembersExportHref } from '@/lib/broadcast-form';
import {
  broadcastRules,
  groupBroadcasts,
  memberAudienceCount,
  pickableMembers,
} from '@/lib/server/broadcasts';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('groups.broadcasts');
  return { title: t('title') };
}

export default async function GroupBroadcastsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ groupId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ groupId }, query] = await Promise.all([params, searchParams]);
  const gate = await gateGroup(groupId, 'permission.group.broadcast');
  if (!gate.ok) return gate.page;

  const [t, locale, rules, history] = await Promise.all([
    getTranslations('groups.broadcasts'),
    getLocale(),
    broadcastRules(),
    groupBroadcasts(groupId),
  ]);
  const open = rules.ok && rules.data.open;
  const [memberCount, members] = open
    ? await Promise.all([memberAudienceCount(groupId), pickableMembers(groupId)])
    : [null, null];

  const sentRaw = query[GROUP_BROADCAST_SENT_PARAM];
  const sent =
    typeof sentRaw === 'string' && IdSchema.safeParse(sentRaw).success ? sentRaw : undefined;

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      {sent === undefined ? null : (
        <output
          className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
          data-testid="broadcast-sent"
        >
          {t('sent')}
        </output>
      )}

      <Panel title={t('compose')}>
        {!rules.ok ? (
          <ReadNotice reason={rules.reason} />
        ) : open ? (
          <GroupBroadcastComposer
            groupId={groupId}
            csrfField={<CsrfField />}
            rules={rules.data}
            memberCount={memberCount}
            members={
              members?.items.map((member) => ({
                userId: member.userId,
                displayName: member.displayName,
              })) ?? null
            }
            directoryTotal={members?.total ?? 0}
          />
        ) : (
          <p className="text-sm text-foreground-muted" data-testid="broadcasts-off">
            {t('off')}
          </p>
        )}
      </Panel>

      <Panel title={t('history')}>
        {history.ok ? (
          <BroadcastCampaigns items={history.data.items} locale={locale} highlight={sent} />
        ) : (
          <ReadNotice reason={history.reason} />
        )}
      </Panel>

      {open ? (
        <Panel title={t('export')} description={t('exportHint')}>
          {/* A plain anchor: a download is a GET the browser saves. */}
          <a
            href={groupMembersExportHref(groupId)}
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
