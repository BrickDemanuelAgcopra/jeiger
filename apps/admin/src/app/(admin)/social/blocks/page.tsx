/**
 * Social ▸ Blocks (`SOC-1`; feature map §19 row "Block / report users": "User
 * moderation"; P95 · TASK-095).
 *
 * A block is a person's own decision and always works — no flag, no plan, no
 * rule — so there is nothing to configure about it and it is never listed (who
 * somebody blocked is exactly what they would not want an operator browsing).
 * What an operator does meet is the report that often comes with it: a case
 * about an account, decided on the Moderation Queue.
 */

import type { Metadata } from 'next';

import { EditorLink, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel } from '@/components/panel';
import { SocialConsole } from '@/components/social/social-console';

export const metadata: Metadata = { title: 'Blocks' };

export default function BlocksPage(): React.JSX.Element {
  return (
    <>
      <PageHeader
        title="Blocks"
        description="A block always works and is never listed. What arrives here is the report that usually comes with it."
      />
      <Panel title="What happens when somebody blocks">
        <p className="text-sm text-foreground-muted">
          A block hides each person from the other and needs no rule and no plan; nobody&rsquo;s
          blocks are shown to an operator. Reporting the account at the same time files a case about
          a <Key>user</Key>, listed below and decided on the{' '}
          <EditorLink href="/trust-safety/moderation-queue">Moderation Queue</EditorLink>.{' '}
          <Key>social.report_note_required_for</Key> names the report reasons that must come with a
          note. What each enforcement does to the account is{' '}
          <EditorLink href="/trust-safety/rules">Trust &amp; Safety ▸ Rules</EditorLink>.
        </p>
      </Panel>
      <SocialConsole name="blocks" />
    </>
  );
}
