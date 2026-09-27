/**
 * Social ▸ Messages (`SOC-2`, `SOC-4`; feature map §19 rows "Direct messaging",
 * "Chat extras" and "Review Before You Send"; P95 · TASK-095).
 *
 * §19's Super Admin column — "messaging system, entitlements, retention,
 * moderation, rate limits" — as the `messaging.*` rows, plus P74's chat-safety
 * panel and P71's extras, which moved here from Dating ▸ Matching Rules once a
 * chat console existed (PRD §12 q446). No message body is on this page: the
 * one reader of a conversation is the Support Console's, which needs
 * `permission.user.impersonate`, a reason, and writes `admin_audit` first.
 */

import type { Metadata } from 'next';

import { EditorLink, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel } from '@/components/panel';
import { SocialConsole } from '@/components/social/social-console';

export const metadata: Metadata = { title: 'Messages' };

export default function MessagesPage(): React.JSX.Element {
  return (
    <>
      <PageHeader
        title="Messages"
        description="How long messages may be, how fast they may be sent, how long they are kept, and the safety model that reads a sender's own words before they are written."
      />

      <Panel title="What these rules do">
        <div className="space-y-2 text-sm text-foreground-muted">
          <p>
            <Key>messaging.retention_days</Key> is how long a message is kept; with no row it is
            kept until an administrator says otherwise (PRD §12 q85), and the sweep runs on{' '}
            <Key>messaging.retention_cron</Key>. The two rates bound new conversations and messages
            per sender; <Key>messaging.free_dm_daily_limit</Key> is how many people a free account
            may start a conversation with in a day.
          </p>
          <p>
            <strong>Review Before You Send</strong> scores the sender&rsquo;s own words with the{' '}
            <Key>messaging.review_prompt_key</Key> prompt (see{' '}
            <EditorLink href="/ai/safety-models">AI ▸ Safety Models</EditorLink>).{' '}
            <Key>messaging.review_rules</Key> is per region and its thresholds ship unset — with
            none set the model is never asked, so a fresh deployment sends no private text to a
            vendor. GIFs, voice notes and the Question Game are each behind their flag; a voice
            note&rsquo;s length and bitrate are the <Key>media.*</Key> rows at{' '}
            <EditorLink href="/profiles/media">Profiles ▸ Media</EditorLink>, and the questions are
            the{' '}
            <EditorLink href="/profiles/prompts-opening-moves?catalog=question_game">
              question_game catalogue
            </EditorLink>
            . These rows govern every chat — a match&rsquo;s, a group&rsquo;s, an event&rsquo;s and
            a business inbox — which is why they moved here from Dating ▸ Matching Rules (PRD §12
            q446).
          </p>
          <p>
            Reading a conversation is{' '}
            <EditorLink href="/system/support-console">System ▸ Support Console</EditorLink>
            &rsquo;s, for one account, with a reason, recorded before a single message is shown.
            There is deliberately no platform-wide list or search of messages.
          </p>
        </div>
      </Panel>

      <SocialConsole name="messages" />
    </>
  );
}
