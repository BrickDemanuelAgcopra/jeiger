/**
 * AI ▸ Summaries/Insights (`AI-1`, `BIZ-6`, `INB-1`, feature map §24, §33, §40
 * · P84d).
 *
 * P84b's derived-text family: text a model wrote that is already on a page by
 * the time anybody reads it. Three of the four are one model call per listing —
 * the summary, the review highlights and the Popular Offerings are written
 * together by `api-worker` into `business_ai_digests` and read back by the
 * listing page and every result card, never computed on a read and never
 * indexed. The fourth is the lead summary at the head of a quote-request thread.
 *
 * ## The flag is asked twice, and that is what "turn AI off" has to mean
 *
 * `ai_business_digest` gates the job that **writes** and the read that
 * **renders**, so turning it off stops the paragraphs appearing whatever is
 * already stored. An operator who switches AI off means to stop seeing text a
 * model wrote; a flag that only stopped new writes would leave last week's on
 * every page.
 *
 * ## Both prompts run with no feature key, on purpose
 *
 * A nightly job has no account, so `can()` has no plan to resolve against and a
 * key would refuse **every** rebuild at the `plan` step rather than gate
 * anything (q543, q592). What bounds them instead is each row's own
 * `daily_limit`, counted against one shared bucket — which is why this screen
 * says so and links to the usage numbers.
 */

import type { Metadata } from 'next';

import { AiConsoleRules, CapabilityPanel, PromptStatus } from '@/components/ai/ai-panels';
import { EditorLink, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel } from '@/components/panel';
import { AI_RULE_EDITORS } from '@/lib/ai-consoles';
import { can } from '@/lib/operator';
import { aiStatus, promptKeys } from '@/lib/server/ai';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Summaries/Insights' };

export default async function AiSummariesPage(): Promise<React.JSX.Element> {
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
        title="Summaries/Insights"
        description="Text a model wrote that is on a page before anybody asks for it: a business's summary, its review highlights, its Popular Offerings, and the summary at the head of a lead's thread."
      />

      <CapabilityPanel status={status} only={['chat']} />

      <Panel
        title="The business digest"
        description="One model call per listing, written by api-worker and read back by the listing page and every result card."
      >
        <div className="space-y-3">
          <PromptStatus
            configKey="business.ai_digest_prompt_key"
            settings={settings}
            registered={registered}
            what="the summary, the highlights and the Popular Offerings"
          />
          <p className="text-sm text-foreground-muted">
            Three parts from one call, and they fail independently: a summary that cites nothing it
            was shown is refused, a highlight names the review it came from, and an offering is
            picked <strong>by tag</strong> from the listing&rsquo;s own products and keeps the
            platform&rsquo;s name for it. An invented dish on a public card reads exactly like a
            real one and is found out by ordering it.
          </p>
          <p className="text-xs text-foreground-muted">
            A listing whose menu is not in the product catalogue therefore has no offerings at all
            (PRD §12 q591), and the generated summary <strong>replaces</strong> the matched
            fragments on a result card rather than adding a second line (q589).{' '}
            <Key>business.ai_digest_refresh</Key> decides when a digest is rebuilt — and its minimum
            review count also takes one <em>down</em> when moderation or an erasure removes the
            reviews it was grounded in.
          </p>
        </div>
      </Panel>

      <Panel
        title="Lead summaries"
        description="One line at the head of a quote-request thread in the business inbox."
      >
        <div className="space-y-3">
          <PromptStatus
            configKey="services.lead_summary_prompt_key"
            settings={settings}
            registered={registered}
            what="the summary on a lead's thread"
          />
          <p className="text-sm text-foreground-muted">
            Written <strong>once</strong>, when the thread opens, and a project edited afterwards is
            not re-summarised: re-running a model on every update would be an unbounded per-project
            bill for a line nobody is waiting on (PRD §12 q590). It summarises the request the
            business received, which is what the business can already read.
          </p>
        </div>
      </Panel>

      <Panel
        title="Neither prompt names a feature key"
        description="And that is what lets them run at all."
      >
        <p className="text-sm text-foreground-muted">
          A nightly job runs with no account in the request, so there is no plan for{' '}
          <span className="font-mono">can()</span> to resolve against. Naming a key would not
          restrict either feature — it would refuse <em>every</em> call at the{' '}
          <span className="font-mono">plan</span> step. What gates them instead:{' '}
          <Key>ai.enabled</Key>, a configured chat provider, the flags below, the prompt row&rsquo;s{' '}
          <Key>active</Key>, and its own <Key>daily_limit</Key> — which for an unattended prompt is
          counted against <strong>one shared bucket</strong> and is the only real cost ceiling it
          has. Both limits are unset today; what they are spending is on{' '}
          <EditorLink href={AI_RULE_EDITORS.usage}>AI ▸ Usage/Cost</EditorLink> under{' '}
          <span className="font-mono">(platform)</span>.
        </p>
      </Panel>

      <AiConsoleRules
        console="summaries-insights"
        settings={settings}
        flags={flags}
        canEdit={can(session, 'permission.config.edit')}
      />
    </>
  );
}
