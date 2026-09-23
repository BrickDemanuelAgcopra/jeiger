/**
 * AI ▸ Safety Models (`AI-1`, `TS-3`, `MED-1`, feature map §17, §31, §33,
 * §40 · P84d, P85e).
 *
 * No longer half built. P84d named three detector families as TASK-085's; all
 * three arrived, and this screen is now the whole of what a model is asked to
 * judge about a person on this platform:
 *
 * - **Review Before Send** (P71) — a message or a Note, before it is written.
 * - **The media detectors** (P85a) — nudity, weapon, QR code, celebrity and the
 *   dish labels, one `vision()` call per uploaded item.
 * - **The text detectors and the Deception Detector** (P85b) — spam, scam,
 *   hate/harassment, fake profiles and fake reviews, plus a score that is
 *   arithmetic over seven account signals and asks no model at all.
 *
 * ## Counting the off-switches honestly, which the two ADRs disagree about
 *
 * ADR-099 says the media detectors ship behind "four independent off-switches,
 * all off"; ADR-100 corrects the arithmetic for the text ones and says three,
 * because `ai.enabled` defaults to **true** — it is a kill switch, not a gate.
 * This screen states the corrected count for both families, because an operator
 * asking "is anything being sent to a vendor?" is asking a question with a
 * number in it, and one door too many is a wrong answer.
 *
 * ## This node was promised to the screen that already has it
 *
 * P74 put the chat-safety panel on Dating ▸ Matching Rules with the comment
 * "AI ▸ Safety Models are TASK-095's. The match chat is where a dater meets
 * both, so the panel sits on Matching Rules (PRD §12 q446)." That node is now
 * TASK-084's, and the temptation is to take `messaging.review_rules` and
 * `messaging.review_prompt_key` back. It is the wrong move: one config row has
 * one home, and the home is the screen whose operator manages the feature. So
 * this page names them and links there, and `test/unit/ai-consoles.test.ts`
 * asserts the split in both directions.
 *
 * ## What the shipped state actually is, which a console must not misreport
 *
 * The review thresholds are false-positive rates and they ship **null**, and
 * with none set the model is **never asked** — a fresh deployment sends no
 * private message text to a vendor at all. That is a stronger statement than
 * "the feature is off", and it is the one an operator needs before they set a
 * number.
 */

import type { Metadata } from 'next';

import {
  AiConsoleRules,
  CapabilityPanel,
  ElsewherePanel,
  PromptStatus,
} from '@/components/ai/ai-panels';
import { EditorLink, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel } from '@/components/panel';
import { AI_RULE_EDITORS } from '@/lib/ai-consoles';
import { can } from '@/lib/operator';
import { aiStatus, promptKeys } from '@/lib/server/ai';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Safety Models' };

export default async function AiSafetyModelsPage(): Promise<React.JSX.Element> {
  const [session, status, registered, settings, flags] = await Promise.all([
    currentSession(),
    aiStatus(),
    promptKeys(),
    listConfig(),
    listFlags(),
  ]);

  return (
    <>
      <PageHeader
        title="Safety Models"
        description="Every machine judgement this platform makes about a person: what they wrote, what they sent, and what their account looks like. Each family ships with its deciding numbers unset, which means no text and no photograph reaches a vendor until somebody writes one."
      />

      <CapabilityPanel status={status} only={['chat', 'vision']} />

      <Panel
        title="Review Before Send"
        description="One service behind one port, asked by every surface that carries a person's words."
      >
        <div className="space-y-3">
          <PromptStatus
            configKey="messaging.review_prompt_key"
            settings={settings}
            registered={registered}
            what="the review a message is judged by"
          />
          <p className="text-sm text-foreground-muted">
            It runs{' '}
            <strong>after the shape and the dedupe and before any allowance or write</strong>, so a
            refusal costs nothing and leaves no row. Two surfaces carry a person&rsquo;s words — the
            chat send path and the Note hook — and both ask the same service, because two surfaces
            judging by two rules is the thing a single port exists to prevent.
          </p>
          <p className="text-sm text-warning">
            Its thresholds are false-positive rates and they ship <strong>null</strong>. With none
            set the model is <strong>never asked</strong>: a fresh deployment sends no private
            message text to a vendor. Setting one is the decision that starts it.
          </p>
          <p className="text-xs text-foreground-muted">
            A model that cannot answer — no prompt, a refusal, a timeout, prose — is a{' '}
            <em>config</em> decision (<span className="font-mono">onUnavailable</span>, which ships{' '}
            <span className="font-mono">allow</span>), not a hard-coded failure mode. The outcome
            and the score are logged; <strong>the text never is</strong>.
          </p>
        </div>
      </Panel>

      <Panel
        title="The rules that need no model"
        description="Deterministic moderation, which runs whether or not a vendor is reachable."
      >
        <p className="text-sm text-foreground-muted">
          <Key>moderation.prohibited_terms</Key> is a word list and{' '}
          <Key>moderation.media_review_required</Key> decides which owner types a person looks at
          regardless of any score. Neither asks anything of anybody — they are the floor the
          detectors above <em>add</em> to, which is why switching a detector off never switches
          moderation off. What they feed is the queue at{' '}
          <EditorLink href="/trust-safety/moderation-queue">
            Trust &amp; Safety ▸ Moderation Queue
          </EditorLink>
          , and the rules that open a case are{' '}
          <EditorLink href="/trust-safety/rules">Trust &amp; Safety ▸ Rules</EditorLink>&rsquo;s.
        </p>
      </Panel>

      <Panel
        title="The media detectors"
        description="One vision call per uploaded item. Two acts, and rejection is not one of them."
      >
        <div className="space-y-3">
          <PromptStatus
            configKey="moderation.media_prompt_key"
            settings={settings}
            registered={registered}
            what="the detectors that look at an image"
          />
          <p className="text-sm text-foreground-muted">
            Nudity, weapon, QR code, celebrity and the dish labels are answered by{' '}
            <strong>one</strong> call rather than six: six cost six times as much for the same
            grounding and can disagree about one photograph. A sixth signal,{' '}
            <span className="font-mono">stolen_photo</span>, is an exact perceptual-hash match
            against a <em>different owner&rsquo;s</em> item and asks no vendor anything.
          </p>
          <p className="text-sm text-foreground-muted">
            <Key>moderation.thresholds</Key> holds an item <strong>pending</strong> for a person.{' '}
            <Key>moderation.blur_thresholds</Key> marks it <strong>sensitive</strong>, which is the
            Private Detector&rsquo;s blur. Two keys rather than one range, because holding something
            for review and hiding it until a viewer asks are separate judgements — and a sensitive
            item is <strong>never promoted to the CDN</strong>, so the blur is not a convention a
            stable URL defeats. <strong>Nothing is ever rejected by a machine</strong>: a property
            test asserts that no combination of scores and thresholds can produce one.
          </p>
          <p className="text-sm text-warning">
            Three doors, all shut on a fresh deployment — the <Key>media_ai_moderation</Key> flag is
            off, the prompt above is unregistered, and both threshold maps are empty. With no number
            in either map the model is <strong>never asked</strong>. The deterministic rules run
            whatever this is set to, so switching it on adds judgements and removes none.
          </p>
          <p className="text-xs text-foreground-muted">
            What a moderator then does with a held item is at{' '}
            <EditorLink href="/trust-safety/moderation-queue">
              Trust &amp; Safety ▸ Moderation Queue
            </EditorLink>
            , where a decision may set or clear the blur independently of approving the item —
            approving something and deciding everybody may see it unasked are the same two
            judgements again.
          </p>
        </div>
      </Panel>

      <Panel
        title="The text detectors and the Deception Detector"
        description="Spam, scam, hate and harassment, fake profiles, fake reviews — and a score that asks no model."
      >
        <div className="space-y-3">
          <PromptStatus
            configKey="trust.detector_prompt_key"
            settings={settings}
            registered={registered}
            what="the five detectors that read what somebody wrote"
          />
          <p className="text-sm text-foreground-muted">
            One call for all five, told the fields and nothing about who wrote them. The Deception
            Detector is not among them: it is <strong>arithmetic</strong> over seven account signals
            — never an address, and never an IP in any form — normalised so that it shares the same
            threshold map, and it runs nightly rather than on a write.
          </p>
          <p className="text-sm text-foreground-muted">
            <Key>trust.detector_thresholds</Key> opens a Trust &amp; Safety case.{' '}
            <Key>trust.detector_flag_thresholds</Key> only annotates a queue item. Both ship with no
            value, and <strong>a detection never enforces</strong>: warning, removing, restricting
            and banning stay a moderator&rsquo;s, behind the case queue&rsquo;s own permission.
          </p>
          <p className="text-sm text-foreground-muted">
            The findings, the per-detector tally and the false-positive rate that makes a threshold
            tunable at all are at{' '}
            <EditorLink href="/trust-safety/spam-fraud-deception">
              Trust &amp; Safety ▸ Spam/Fraud/Deception
            </EditorLink>
            , which reads and measures and cannot act.{' '}
            <strong>A rate nobody has judged reads as blank, never as zero</strong> — an unmeasured
            detector must not report a reassuring number.
          </p>
        </div>
      </Panel>

      <ElsewherePanel
        keys={[
          'messaging.review_rules',
          'messaging.review_prompt_key',
          'trust.detector_thresholds',
          'trust.detector_flag_thresholds',
          'trust.detector_prompt_key',
          'trust.detector_timeout_ms',
          'trust.detector_max_chars',
          'trust.detector_reasons',
          'trust.deception_scan_cron',
          'trust.deception_lookback_days',
        ]}
      >
        <div className="space-y-3 pb-3 text-sm text-foreground-muted">
          <p>
            P74 put the chat-safety panel on Matching Rules while this node was still somebody
            else&rsquo;s work (PRD §12 q446), and it stays there: the match chat is where a dater
            meets both halves, and moving the rows now would put one config row in two places.
          </p>
          <p>
            The text detectors&rsquo; eight rows stay at{' '}
            <EditorLink href="/trust-safety/rules">Trust &amp; Safety ▸ Rules</EditorLink> for a
            different reason: that screen edits the whole <span className="font-mono">trust.</span>{' '}
            family through one prefix, and a prefix cannot be half-owned. Taking these would leave
            the rest of the family on a screen that no longer shows all of it, with no way for an
            operator to tell which of the two to trust.
          </p>
        </div>
      </ElsewherePanel>

      <AiConsoleRules
        console="safety-models"
        settings={settings}
        flags={flags}
        canEdit={can(session, 'permission.config.edit')}
      />

      <p className="text-xs text-foreground-muted">
        Everything a model here is asked is bounded by <Key>ai.enabled</Key> and by the prompt
        row&rsquo;s own limits, at{' '}
        <EditorLink href={AI_RULE_EDITORS.prompts}>AI ▸ Models/Prompts</EditorLink>.
      </p>
    </>
  );
}
