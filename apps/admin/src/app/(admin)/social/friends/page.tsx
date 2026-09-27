/**
 * Social ▸ Friends (`SOC-1`; feature map §19 row "Friends": "Enable, connection
 * settings, privacy, geo config"; P95 · TASK-095).
 *
 * The `friends_enabled` flag and the six `social.*` rows. Who is friends with
 * whom is never listed — that is a person's own screen.
 */

import type { Metadata } from 'next';

import { Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel } from '@/components/panel';
import { SocialConsole } from '@/components/social/social-console';

export const metadata: Metadata = { title: 'Friends' };

export default function FriendsPage(): React.JSX.Element {
  return (
    <>
      <PageHeader
        title="Friends"
        description="Whether friends exist at all, how many a person may have and ask for, how long a declined request waits, and how far Friends Nearby looks."
      />
      <Panel title="What these rules do">
        <p className="text-sm text-foreground-muted">
          <Key>friends_enabled</Key> is asked by the service for every friend request, so turning it
          off stops new requests without touching anybody&rsquo;s existing friends.{' '}
          <Key>social.friend_request_cooloff_hours</Key> is how long a declined request keeps the
          sender from asking again. Friends Nearby searches within{' '}
          <Key>social.nearby_default_radius_km</Key> unless the person asks for more, never beyond{' '}
          <Key>social.nearby_max_radius_km</Key>. Nobody&rsquo;s friends are listed here: that is
          their own screen.
        </p>
      </Panel>
      <SocialConsole name="friends" />
    </>
  );
}
