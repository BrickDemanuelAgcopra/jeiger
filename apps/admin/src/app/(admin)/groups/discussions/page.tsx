/**
 * Groups ▸ Discussions (`GRP-4`, feature map §10's discussions row, Super Admin
 * column).
 *
 * > "Enable, sorting, moderation queue, notifications"
 *
 * All four of those, and **not** a browser of every group's posts. That is the
 * whole design decision on this screen, and it is worth stating:
 *
 * - **Enable, sorting and the limits** are `config` rows — `group.discussions_*`
 *   — so they are the config editor pointed at that prefix. A discussions
 *   console that restated them would be a second copy of numbers the service
 *   applies on every write.
 * - **The moderation queue** is not here because it is not separate. P50 files
 *   a reported discussion with Trust &amp; Safety through `TRUST_REPORTS`, so it
 *   arrives as a case on the queue every other report arrives on, and
 *   `trust.action` `remove_content` is consumed by the module that owns the row.
 *   A second queue would be a second place for a decision to be recorded.
 * - **Notifications** are the `group.discussion.*` templates, on the
 *   notifications console.
 *
 * ## Why there is no platform-wide list of discussions
 *
 * A private group may hide its discussions from non-members, and
 * `groupVisibilityFor` is the one implementation of that rule —
 * `DiscussionService.board` runs it for every reader. A console that listed
 * every group's posts would either have to re-implement the rule or bypass it,
 * and bypassing it would publish, to sixteen internal roles, exactly the
 * content §10 lets organizers withhold. Somebody investigating a specific post
 * reaches it through its **case**, which carries the entity it is about.
 */

import type { Metadata } from 'next';
import Link from 'next/link';

import { SettingsScreen } from '@/components/config/settings-screen';
import { PageHeader, Panel } from '@/components/panel';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Group Discussions' };

export default async function GroupDiscussionsPage(): Promise<React.JSX.Element> {
  const [session, settings] = await Promise.all([currentSession(), listConfig()]);
  const canEdit = session !== undefined && can(session, 'permission.config.edit');

  return (
    <>
      <PageHeader
        title="Group discussions"
        description="Whether discussions exist, how they sort, what may be written and how often — the rules §10 gives the Super Admin. Reported posts are not a queue of their own: they are filed with Trust & Safety and arrive on the moderation queue with every other report."
      />

      <SettingsScreen
        settings={settings}
        canEdit={canEdit}
        prefixes={['group.discussion']}
        emptyMessage="No discussion rule is catalogued, which would be a build problem rather than an empty console."
      />

      <Panel title="Where reported posts go">
        <p className="text-sm text-foreground-muted">
          A reported discussion is filed with Trust &amp; Safety and works as a case on{' '}
          <Link href="/trust-safety/moderation-queue" className="underline underline-offset-2">
            Trust &amp; Safety ▸ Moderation Queue
          </Link>
          , with the organizer keeping their own queue row against the same case. Removing the post
          is the enforcement action <span className="font-mono">remove_content</span>, consumed by
          the module that owns the row — so one decision, recorded once.
        </p>
        <p className="mt-2 text-sm text-foreground-muted">
          There is deliberately no platform-wide list of posts here. A private group may hide its
          discussions, and that rule has one implementation; a console that listed every group’s
          posts would have to bypass it, which would show sixteen internal roles exactly what §10
          lets organizers withhold.
        </p>
      </Panel>
    </>
  );
}
