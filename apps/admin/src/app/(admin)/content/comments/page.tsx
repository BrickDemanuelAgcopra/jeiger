/**
 * Content ▸ Comments (`EVT-6`, `GRP-4`; feature map §13 "Event comments & event
 * chat", §12 "Group discussions"; P95 · TASK-095).
 *
 * P50 built comments and discussions with **no admin read**: an organizer
 * moderates their own event's comments, a report files with trust through
 * `TRUST_REPORTS`, and `trust.action` `remove_content` comes back to the
 * owning module (PRD §12 q292). So this is the trust cases about a `comment`
 * or a `discussion`, beside P50's `event.comment*` and `event.chat*` rows. The
 * `group.discussion*` rows stay at Groups ▸ Discussions, whose prefix owns
 * them — linked, never claimed.
 */

import type { Metadata } from 'next';

import { EditorLink, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel } from '@/components/panel';
import { SocialConsole } from '@/components/social/social-console';

export const metadata: Metadata = { title: 'Comments' };

export default function CommentsPage(): React.JSX.Element {
  return (
    <>
      <PageHeader
        title="Comments"
        description="Event comments and group discussions: the cases filed about them, and the rules for comments and event chat."
      />
      <Panel title="Who moderates what">
        <p className="text-sm text-foreground-muted">
          An organizer removes comments on their own event; a report goes to Trust &amp; Safety as a
          case, and a <Key>remove_content</Key> decision there is carried out by the module that
          owns the comment. That is why this page lists cases rather than comments: a comment nobody
          reported is the organizer&rsquo;s business. Group discussion rules are edited at{' '}
          <EditorLink href="/groups/discussions">Groups ▸ Discussions</EditorLink>.
        </p>
      </Panel>
      <SocialConsole name="comments" />
    </>
  );
}
