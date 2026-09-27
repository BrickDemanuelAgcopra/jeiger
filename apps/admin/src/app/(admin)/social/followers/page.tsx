/**
 * Social ▸ Followers (`SOC-1`; feature map §19 row "Followers": "Follower
 * limits/rules"; P95 · TASK-095).
 */

import type { Metadata } from 'next';

import { Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel } from '@/components/panel';
import { SocialConsole } from '@/components/social/social-console';

export const metadata: Metadata = { title: 'Followers' };

export default function FollowersPage(): React.JSX.Element {
  return (
    <>
      <PageHeader
        title="Followers"
        description="How many businesses, groups, organizers and people one account may follow."
      />
      <Panel title="What this rule does">
        <p className="text-sm text-foreground-muted">
          <Key>social.follow_limits</Key> caps follows per kind of thing followed. No follower list
          is drawn here; a business&rsquo;s or group&rsquo;s own follower count is on its own
          dashboard.
        </p>
      </Panel>
      <SocialConsole name="followers" />
    </>
  );
}
