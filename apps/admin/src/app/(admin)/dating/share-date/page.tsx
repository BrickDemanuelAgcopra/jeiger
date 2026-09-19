/**
 * Dating ▸ Share Date (`DATE-6`; feature map §15 "Feature manager, link
 * security, geo flag"; P74 — what P69 left to this task).
 *
 * - **The rules** — `GET /admin/dating/share-date-rules`: the two keys and
 *   `date_event.require_match` (through the config editor), the two flags
 *   whose targeting is the geo experiment, and the live/revoked counts.
 * - **The links** — `GET /admin/dating/share-dates`, newest first: ids, counts
 *   and dates. **No names, contacts or link**, by the API's design: the
 *   manager needs to know a link exists and is being opened, not where
 *   somebody is going tonight.
 * - **Link security** — turn one off, with a reason
 *   (`permission.dating.manage`). A viewer without it reads a sentence naming
 *   the permission instead of a button that would 403.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';

import { CsrfField } from '@/components/csrf-field';
import { Facts, FlagStates, Key, RuleSettings } from '@/components/dating/rule-panels';
import { ShareRevokeForm } from '@/components/dating/share-revoke-form';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { DATING_CONSOLES } from '@/lib/dating-consoles';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { listDateShares, shareDateRules } from '@/lib/server/dating';
import { listFlags } from '@/lib/server/flags';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Share Date' };

export default async function ShareDatePage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const cursorParam = params['cursor'];
  const cursor =
    typeof cursorParam === 'string' && cursorParam.length > 0 ? cursorParam : undefined;
  const [session, rules, shares, settings, flags] = await Promise.all([
    currentSession(),
    shareDateRules(),
    listDateShares(cursor),
    listConfig(),
    listFlags(),
  ]);
  const canRevoke = can(session, 'permission.dating.manage');

  return (
    <>
      <PageHeader
        title="Share Date"
        description="A dater sends the time, place and match of a confirmed Date Event to people they trust, as a link that always shows the live event and expires after the date."
      />

      <Panel title="As Share Date resolves it" description="GET /admin/dating/share-date-rules.">
        {rules.ok ? (
          <Facts
            items={[
              ['Links live', String(rules.data.counts.active)],
              ['Links revoked', String(rules.data.counts.revoked)],
              ['A link expires after the date by (hours)', String(rules.data.expiryHoursAfterEnd)],
              ['Trusted contacts per link', String(rules.data.maxContacts)],
              ['Suggest a Date needs an active match', rules.data.requireMatch ? 'yes' : 'no'],
            ]}
          />
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>

      <Panel
        title="Links"
        description="Newest first. Ids, counts and dates only — never a name, a contact or the link itself."
      >
        {shares.ok ? (
          <div className="space-y-3">
            {canRevoke ? null : (
              <output className="block text-sm text-foreground-muted">
                Turning a link off needs <Key>permission.dating.manage</Key>, which you do not hold.
              </output>
            )}
            <DataTable
              caption="Share Date links, newest first"
              columns={[
                { key: 'id', header: 'Link', mono: true },
                { key: 'event', header: 'Date Event', mono: true },
                { key: 'created', header: 'Created', mono: true },
                { key: 'contacts', header: 'Contacts', numeric: true },
                { key: 'views', header: 'Opened', numeric: true },
                { key: 'state', header: 'State' },
              ]}
              rows={shares.data.items.map((share) => ({
                key: share.id,
                cells: {
                  id: share.id,
                  event: share.eventId,
                  created: share.createdAt,
                  contacts: share.contactCount,
                  views:
                    share.lastViewedAt === null
                      ? String(share.viewCount)
                      : `${share.viewCount} (last ${share.lastViewedAt})`,
                  state:
                    share.revokedAt !== null ? (
                      `revoked ${share.revokedAt}${share.revokedByAdmin ? ' by an administrator' : ''}`
                    ) : canRevoke ? (
                      <ShareRevokeForm shareId={share.id} csrfField={<CsrfField />} />
                    ) : (
                      'live'
                    ),
                },
              }))}
              empty="Nobody has shared a date yet."
            />
            {shares.data.nextCursor === null ? null : (
              <Link
                className="text-sm text-link underline underline-offset-2"
                href={
                  `/dating/share-date?cursor=${encodeURIComponent(shares.data.nextCursor)}` as Route
                }
              >
                Older links
              </Link>
            )}
          </div>
        ) : (
          <ReadNotice reason={shares.reason} />
        )}
      </Panel>

      <FlagStates flags={DATING_CONSOLES['share-date'].flags} result={flags} />
      <RuleSettings
        console="share-date"
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
      />
    </>
  );
}
