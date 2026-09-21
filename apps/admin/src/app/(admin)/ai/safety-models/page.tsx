/**
 * AI ▸ Safety Models (`AI-1`, `TS-3`, feature map §31, §33, §40 · P84d).
 *
 * Half built, like Vision. Review-Before-Send is P71's and runs today; the
 * Private Detector and the deception checks are TASK-085's and are named rather
 * than drawn (P55's rule).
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
  PlannedPanel,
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
        description="Machine judgements about what somebody wrote or sent. One runs today — Review Before Send — and its thresholds ship unset, which means no private text reaches a vendor until somebody decides it should."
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
        title="Moderation thresholds and the word list"
        description="The rules the queue applies once something is reported or scored."
      >
        <p className="text-sm text-foreground-muted">
          <Key>moderation.thresholds</Key>, <Key>moderation.media_review_required</Key> and{' '}
          <Key>moderation.prohibited_terms</Key> are edited below. What they feed is the queue at{' '}
          <EditorLink href="/trust-safety/moderation-queue">
            Trust &amp; Safety ▸ Moderation Queue
          </EditorLink>
          , and the rules that open a case are{' '}
          <EditorLink href="/trust-safety/rules">Trust &amp; Safety ▸ Rules</EditorLink>&rsquo;s.
        </p>
      </Panel>

      <PlannedPanel title="Private Detector, deception and the media detectors" task="TASK-085">
        The detectors that look at an image rather than a sentence, and the review-quality scorer
        behind <span className="font-mono">ServiceMetrics.qualityScore</span> (which is{' '}
        <span className="font-mono">null</span> until one exists). They will be the second caller of{' '}
        <EditorLink href="/ai/vision">vision()</EditorLink>, and their thresholds will appear here.
      </PlannedPanel>

      <ElsewherePanel keys={['messaging.review_rules', 'messaging.review_prompt_key']}>
        <p className="pb-3 text-sm text-foreground-muted">
          P74 put the chat-safety panel on Matching Rules while this node was still somebody
          else&rsquo;s work (PRD §12 q446), and it stays there: the match chat is where a dater
          meets both halves, and moving the rows now would put one config row in two places.
        </p>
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
