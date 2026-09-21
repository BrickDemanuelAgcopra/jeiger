/**
 * AI ▸ Assistant (`AI-1`, `QA-1`, feature map §20, §33, §40 · P84d).
 *
 * ## This screen owns no config row, and that is the finding
 *
 * §33's first row opens "Assistant / business Q&A", and everything behind the
 * assistant JEIGER has actually built is the grounded Q&A answer — whose five
 * `qa.*` rows Content ▸ Q&A claimed at P83d, beside the queue that moderates
 * the questions. Taking them back so that this page had something to edit would
 * put one row in two places, which is the failure "one config row, one home" is
 * written against; and the operator who tunes the grounded answer is the one
 * reading the questions, not the one reading the AI bill.
 *
 * So this page **names** them and links there. What it adds is the pairing
 * nothing else shows: the two flags that have to be on, the capability §29
 * sells, and whether the prompt has been written — three different reasons the
 * section can be absent from a business page, with three different remedies.
 *
 * The dashboard assistant `ai_assistant` gates (`ai.assistant`) has no API yet.
 * It is named rather than drawn, because a panel of controls over a feature
 * that does not exist is worse than a sentence saying so.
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

export const metadata: Metadata = { title: 'Assistant' };

export default async function AiAssistantPage(): Promise<React.JSX.Element> {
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
        title="Assistant"
        description="The grounded answer above a business's Q&A, and the dashboard assistant §33 names beside it. What is built is the first; what is sold is a plan cell that nothing asks for yet."
      />

      <CapabilityPanel status={status} only={['chat']} />

      <Panel
        title="The grounded business answer"
        description="Four things must hold, and each is somebody else's switch."
      >
        <div className="space-y-3">
          <PromptStatus
            configKey="qa.rag_prompt_key"
            settings={settings}
            registered={registered}
            what="the AI answer above a business's Q&A"
          />
          <p className="text-sm text-foreground-muted">
            The section appears on a listing when <Key>business_qa</Key> is on for that reader,{' '}
            <Key>ai_business_qa</Key> is on, <Key>ai.enabled</Key> is true, a chat provider is
            configured and the prompt above is written. Miss any one and the answer is the same{' '}
            <Key>available: false</Key> the reader sees — deliberately, because an invented source
            reads exactly like a real one and none of the five is a thing the reader could do
            differently.
          </p>
          <p className="text-xs text-foreground-muted">
            An answer whose citations name nothing it was shown is <strong>refused</strong>, not
            trimmed: that is what makes &ldquo;grounded&rdquo; a claim rather than a label. Which
            categories take questions at all is <Key>qa.enabled_categories</Key>, on{' '}
            <EditorLink href={AI_RULE_EDITORS.qa}>Content ▸ Q&amp;A</EditorLink> with the queue.
          </p>
        </div>
      </Panel>

      <Panel title="The dashboard assistant" description="Feature map §33's own words; no API yet.">
        <p className="text-sm text-foreground-muted">
          <Key>ai_assistant</Key> gates <Key>ai.assistant</Key>, which §29 sells to businesses and
          organizers, and nothing reads either today. The flag&rsquo;s state and the plan cell are
          shown below so an operator can price and stage the capability before it exists — which is
          the whole point of both shipping off — but there is no assistant to configure here yet.
        </p>
      </Panel>

      <ElsewherePanel keys={['qa.rag_prompt_key', 'qa.rag_timeout_ms', 'qa.rag_grounding']}>
        <p className="pb-3 text-sm text-foreground-muted">
          The grounded answer&rsquo;s three rows are edited beside the questions they answer, where
          the operator who moderates them works.
        </p>
      </ElsewherePanel>

      <AiConsoleRules
        console="assistant"
        settings={settings}
        flags={flags}
        canEdit={can(session, 'permission.config.edit')}
        grantNote={
          <p className="text-sm text-foreground-muted">
            Sold to businesses and organizers, and asked for by nothing. The Q&amp;A answer is{' '}
            <strong>not</strong> gated on it: §29 sells no Q&amp;A tier, so that feature is gated by
            its flags alone and a key invented for it would refuse every account at{' '}
            <span className="font-mono">plan</span>.
          </p>
        }
      />
    </>
  );
}
