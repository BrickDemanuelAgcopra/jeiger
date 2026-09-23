/**
 * Users ▸ Elite/Recognitions (`PROF-5`, `REV-3`, feature map §16, §30, §40 ·
 * P85e · TASK-085e).
 *
 * ## The cohort that could not be listed
 *
 * §40 files this under Users and P31 built the other six cohorts the same way:
 * a sentence naming the criterion and the task that would make it showable,
 * because a list needs an endpoint and none of them had one. This cohort's said
 * TASK-085, and `admin-badges.controller.ts` had said the matching half since
 * P18 — "there is no 'everyone who holds Elite' route here". P85e added it, so
 * this is a list rather than a promise, and a **static route beside**
 * `users/[entry]` rather than another branch inside it: Next resolves the
 * static segment first, and the six cohorts that are still sentences keep the
 * shared file they were always right for.
 *
 * ## What is a recognition, and what decided it
 *
 * Every badge shows `awardedBy` — where it is *expected* to come from — because
 * the answer changes what an operator should do about a wrong one:
 *
 * - **`earned`** is a rule engine's. Three of them run: Elite and first-to-review
 *   nightly from `review.recognition_cron`, Super Organizer from the group
 *   reputation pass, the three RPS badges from the standings job. Fixing a
 *   wrong one means changing a threshold, not revoking a row — the engine will
 *   put it back tonight.
 * - **`plan`** follows a subscription and lapses with it.
 * - **`verification`** follows a review somebody did.
 * - **`admin`** is a hand grant, and a hand grant is the only kind this console
 *   makes.
 *
 * The rule that makes all four safe together: **an administrator's decision
 * outranks an engine's, and the engine enforces that by never writing
 * `granted_by` or `revoked_by`.** So a badge a person granted stays granted and
 * a badge a person revoked stays revoked, whatever tonight's pass concludes.
 *
 * ## Why the criteria are explained here and edited somewhere else
 *
 * `review.elite_criteria`, `review.review_of_the_day` and
 * `review.recommendation_thresholds` are `config` rows, and Content ▸ Reviews
 * edits the whole `review.` family through one prefix. A second editor here
 * would be a second place for one decision — the rule this console applies
 * everywhere, and the reason a prefix cannot be half-owned.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { BadgeKeySchema, badgeDefinition } from '@jeiger/contracts';

import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { badgeHolders, badgeTally } from '@/lib/server/badges';

export const metadata: Metadata = { title: 'Elite/Recognitions' };

/**
 * How `awardedBy` reads on a screen, and what an operator should do about it.
 *
 * The catalogue's four values, spelled out — because "earned" on its own does
 * not tell anybody that revoking such a badge by hand is the wrong remedy.
 */
const SOURCE_NOTE: Readonly<Record<string, string>> = {
  admin: 'Granted by hand, on the account’s own page.',
  earned: 'A nightly rule engine’s. A hand grant or revocation here outranks it, for good.',
  plan: 'Held while a subscription is active, and lapses with it.',
  verification: 'Follows a review somebody did.',
};

export default async function EliteRecognitionsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const query = await searchParams;
  /*
   * A hand-edited `?badge=` narrows to "no badge chosen" rather than reaching
   * the API to be refused — the console's usual posture, and the reason a typo
   * shows the tally instead of an error page.
   */
  const chosen = BadgeKeySchema.safeParse(query['badge']);
  const badgeKey = chosen.success ? chosen.data : undefined;

  const [tally, holders] = await Promise.all([
    badgeTally(),
    badgeKey === undefined ? Promise.resolve(undefined) : badgeHolders(badgeKey),
  ]);

  return (
    <>
      <PageHeader
        title="Elite/Recognitions"
        description="Every recognition the platform awards, who holds it, and which of them a machine decided. Granting and revoking are on an account’s own page, behind permission.badge.manage."
      />

      <Panel
        title="Recognitions"
        description="The badge catalogue, with how many accounts hold each. A badge nobody holds is a zero, not a missing row."
      >
        {tally.ok ? (
          <DataTable
            caption="Catalogued badges and their holders"
            columns={[
              { key: 'badge', header: 'Badge' },
              { key: 'source', header: 'Awarded by' },
              { key: 'active', header: 'Held', numeric: true },
              { key: 'revoked', header: 'Revoked', numeric: true },
            ]}
            rows={tally.data.map((entry) => ({
              key: entry.badgeKey,
              cells: {
                badge: (
                  <>
                    <Link
                      className="text-link underline underline-offset-2"
                      href={`/users/elite-recognitions?badge=${entry.badgeKey}` as Route}
                    >
                      {entry.label}
                    </Link>
                    <span className="block font-mono text-xs text-foreground-muted">
                      {entry.badgeKey}
                    </span>
                  </>
                ),
                source: (
                  <>
                    <span className="block">{entry.awardedBy}</span>
                    <span className="block text-xs text-foreground-muted">
                      {SOURCE_NOTE[entry.awardedBy] ?? ''}
                    </span>
                  </>
                ),
                active: entry.active,
                revoked: entry.revoked,
              },
            }))}
            empty="No badge is catalogued, which means this build has none rather than that nobody holds one."
          />
        ) : (
          <ReadNotice reason={tally.reason} />
        )}
      </Panel>

      {badgeKey === undefined || holders === undefined ? (
        <Panel title="Holders">
          <EmptyNotice>
            Choose a recognition above to list the accounts holding it. There is no browse across
            all of them at once, because the interesting question is always about one.
          </EmptyNotice>
        </Panel>
      ) : (
        <Panel
          title={`${badgeDefinition(badgeKey)?.label ?? badgeKey} — holders`}
          description="Newest grant first, revocations included. A revoked badge keeps its row, because “did this account ever hold Elite?” is what an appeal asks."
        >
          {holders.ok ? (
            <>
              <DataTable
                caption="Accounts holding this recognition"
                columns={[
                  { key: 'account', header: 'Account' },
                  { key: 'status', header: 'Status' },
                  { key: 'decided', header: 'Decided by' },
                  { key: 'reason', header: 'Reason' },
                  { key: 'when', header: 'Granted', mono: true },
                ]}
                rows={holders.data.items.map((holder) => ({
                  key: holder.userId,
                  cells: {
                    account: (
                      <>
                        <Link
                          className="text-link underline underline-offset-2"
                          href={`/users/${encodeURIComponent(holder.userId)}` as Route}
                        >
                          {holder.displayName ?? 'No display name'}
                        </Link>
                        <span className="block font-mono text-xs break-all text-foreground-muted">
                          {holder.userId}
                        </span>
                      </>
                    ),
                    status: holder.status,
                    /*
                     * `granted_by` null is the engine, not a missing value —
                     * which is the whole of how "an administrator outranks the
                     * engine" is enforced, so it is spelled out rather than
                     * dashed.
                     */
                    decided:
                      holder.status === 'revoked' ? (
                        holder.revokedBy === null ? (
                          <span className="text-xs text-foreground-muted">a rule engine</span>
                        ) : (
                          <span className="font-mono text-xs break-all">{holder.revokedBy}</span>
                        )
                      ) : holder.grantedBy === null ? (
                        <span className="text-xs text-foreground-muted">a rule engine</span>
                      ) : (
                        <span className="font-mono text-xs break-all">{holder.grantedBy}</span>
                      ),
                    reason: holder.reason.length === 0 ? <Dash /> : holder.reason,
                    when: holder.revokedAt ?? holder.grantedAt,
                  },
                }))}
                empty="Nobody holds this recognition. For an engine-awarded badge on a new deployment that is the expected state — the nightly pass has nothing to look at yet."
              />
              <p className="pt-3 text-sm text-foreground-muted">
                {pageSummary(holders.data.items.length, holders.data.total, 'accounts')}
              </p>
            </>
          ) : (
            <ReadNotice reason={holders.reason} />
          )}
        </Panel>
      )}

      <Panel
        title="What makes somebody Elite, and where it is decided"
        description="Config rows, edited at Content ▸ Reviews — this screen explains them and does not offer a second editor."
      >
        <div className="space-y-2 text-sm text-foreground-muted">
          <p>
            <span className="font-mono">review.elite_criteria</span> is the whole rule: a window, a
            count of published reviews to earn each tier and a smaller count to keep it, plus mild
            quality conditions. The two counts are not the same number on purpose — without that gap
            a badge would flicker on and off from one night to the next, which is worse than not
            having it. Elite Black <strong>replaces</strong> Elite rather than stacking with it.
          </p>
          <p>
            <span className="font-mono">review.recommendation_thresholds</span> decides when a
            review stops being recommended, and ships with <strong>no row at all</strong> — so every
            review is recommended and the &ldquo;not recommended&rdquo; condition in the Elite
            criteria currently excludes nobody. That is deliberate: the confidence at which a
            machine turns somebody&rsquo;s writing down is a policy decision, and no document states
            a number.
          </p>
          <p>
            <span className="font-mono">review.recognition_cron</span> is when the pass runs, and{' '}
            <span className="font-mono">review.review_of_the_day</span> is the neighbouring rule it
            also applies. All four are edited at{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={'/content/reviews' as Route}
            >
              Content ▸ Reviews
            </Link>
            , which owns the whole <span className="font-mono">review.</span> family.
          </p>
          <p>
            Two of feature map §16&rsquo;s recognitions are{' '}
            <strong>not built and not stubbed</strong>: check-in badges, because nothing on this
            platform is a consumer check-in — the restaurant kiosk&rsquo;s is a host marking a party
            arrived — and achievements, because no document names one.
          </p>
        </div>
      </Panel>
    </>
  );
}
