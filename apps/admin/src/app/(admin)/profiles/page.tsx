/**
 * Profiles (feature map §40 ▸ Profiles).
 *
 * The four nodes are three tables and one config family — `profile_fields`, `topics`, `catalog_items` and the `media.*` keys — joined by being the answer to "what may somebody put on a profile".
 *
 * Below them, `PROF-6` (P87d). §2 row 22's Super Admin column asks for three
 * things — "Sharing flag, deep-link security, referral analytics" — and §40
 * gives them no node, so they go on the page that already exists rather than as
 * an invented child: the nav catalogue is compared to the document by a test,
 * and a child nobody wrote breaks the only thing keeping it honest (P85e).
 *
 * Nothing is edited here. The flag is System ▸ Feature Flags' and the two
 * numbers are the config editor's, and both are resolved by
 * `GET /admin/profile/recommendations` through the very services the feature
 * runs on — so the panel cannot drift from what it describes. The figures are
 * recomputed from `profile_recommendations`, and an unmeasured acceptance rate
 * is drawn blank rather than as nought per cent, which is the most misleading
 * number such a screen can print.
 */

import type { Metadata } from 'next';

import { Panel, ReadNotice } from '@/components/panel';
import { EditorLink, Facts } from '@/components/dating/rule-panels';
import { RULE_EDITORS } from '@/lib/dating-consoles';
import { SectionPage } from '@/components/shell/section-page';
import { recommendationRules } from '@/lib/server/profiles';

export const metadata: Metadata = { title: 'Profiles' };

/** A rate a nobody has produced yet is blank, never `0.0%` (P85e). */
function rate(value: number | null): string {
  return value === null ? '—' : `${(value * 100).toFixed(1)}%`;
}

export default async function ProfilesPage(): Promise<React.JSX.Element> {
  const recommendations = await recommendationRules();

  return (
    <>
      <SectionPage
        path="/profiles"
        description="What a profile may contain: the field catalogue and its limits, the interest and topic taxonomy, the prompt and Opening Move catalogues, and the media rules."
      />

      <Panel
        title="Recommend a profile (PROF-6)"
        description={
          <>
            GET /admin/profile/recommendations. A single-use, expiring link that names an account
            only once its recipient accepts it. Nothing is edited here: the switch is{' '}
            <EditorLink href={RULE_EDITORS.flags}>System ▸ Feature Flags</EditorLink> and the two
            numbers are <EditorLink href="/system/global-settings">Central Settings</EditorLink>.
          </>
        }
      >
        {recommendations.ok ? (
          <div className="space-y-4">
            <Facts
              items={[
                [
                  'Feature switch (profile_recommendations)',
                  recommendations.data.enabled ? 'on' : 'off',
                ],
                ['A link lives for (hours)', String(recommendations.data.rules.expiryHours)],
                [
                  'Unaccepted links one account may hold',
                  String(recommendations.data.rules.maxLive),
                ],
              ]}
            />
            <p className="text-xs text-foreground-muted" data-testid="flag-note">
              The switch is resolved with no context, so a flag targeted at a country reads off here
              and is still on where it is targeted. Whether a person&rsquo;s profile may be
              recommended at all is their own setting (<code>allowProfileSharing</code>), which
              ships on — this switch is what keeps the feature closed on a fresh deployment.
            </p>

            <section className="space-y-1.5" aria-labelledby="referral-figures">
              <h3 id="referral-figures" className="text-sm font-medium">
                Referral analytics — the last {recommendations.data.insights.windowDays} days
              </h3>
              <Facts
                items={[
                  ['Links sent', String(recommendations.data.insights.recommended)],
                  ['Opened at least once', String(recommendations.data.insights.opened)],
                  ['Accepted', String(recommendations.data.insights.accepted)],
                  ['Turned off by their sender', String(recommendations.data.insights.revoked)],
                  ['Acceptance rate', rate(recommendations.data.insights.acceptanceRate)],
                ]}
              />
              <p className="text-xs text-foreground-muted" data-testid="figures-note">
                Counted over the links <em>created</em> in the window, and recomputed from the rows
                rather than from a counter. &ldquo;Opened&rdquo; is first reads only, so a link two
                people looked at counts once. A blank acceptance rate means nothing was recommended
                — not that nothing was accepted.
              </p>
            </section>
          </div>
        ) : (
          <ReadNotice reason={recommendations.reason} />
        )}
      </Panel>
    </>
  );
}
