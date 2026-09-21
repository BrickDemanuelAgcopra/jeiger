/**
 * The AI section landing — and §33's two rows that have no §40 node
 * (`AI-1`, feature map §33, §40 · P84d · TASK-084d).
 *
 * > "AI event generation & description writing"
 * > "**New:** AI event planner, AI gift suggestions, RPS trash-talk bot"
 *
 * §33 has five rows and §40 gives this section nine children, and the two do
 * not line up: those two rows describe four features and §40 names none of
 * them. P55's rule puts a screen §40 gives no node on a page that already
 * exists — the Events landing does exactly this for §11's Super Admin column —
 * so they go here, with the section index beneath them. Inventing *AI ▸
 * Generation* would break the one test holding `lib/nav.ts` to the document.
 *
 * ## What an operator actually comes here to find out
 *
 * "The feature is on and nothing happens" has five answers on this platform and
 * a console that showed only the flags would answer none of them. So the top of
 * every AI screen is the same: the kill switch, then which capabilities have a
 * provider, then — per feature — whether the prompt it names has been written.
 * All five P84 prompts ship **named and unregistered** (q586, q592, q593), so on
 * a fresh deployment the honest sentence is not "AI is off" but "nobody has
 * written the copy yet", and that is what `PromptStatus` says.
 */

import type { Metadata } from 'next';

import { CapabilityPanel, PromptStatus } from '@/components/ai/ai-panels';
import { FlagStates, GrantList, Key, EditorLink } from '@/components/dating/rule-panels';
import { SettingsScreen } from '@/components/config/settings-screen';
import { PageHeader, Panel } from '@/components/panel';
import { SectionIndex } from '@/components/shell/section-index';
import { AI_CONSOLES, AI_RULE_EDITORS } from '@/lib/ai-consoles';
import { navSectionOf } from '@/lib/nav';
import { can } from '@/lib/operator';
import { aiStatus, promptKeys } from '@/lib/server/ai';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'AI' };

export default async function AiSectionPage(): Promise<React.JSX.Element> {
  const [session, status, registered, settings, flags] = await Promise.all([
    currentSession(),
    aiStatus(),
    promptKeys(),
    listConfig(),
    listFlags(),
  ]);
  const section = navSectionOf('/ai');

  return (
    <>
      <PageHeader
        title="AI"
        description="Every model call the platform makes, what it costs and what it is allowed to say — plus the four generated features §33 describes and §40 gives no node of its own: the event description drafter, the event planner, gift suggestions and the RPS trash-talk bot."
      />

      <CapabilityPanel status={status} />

      <Panel
        title="Generation: descriptions, plans, presents and banter"
        description="§33 rows 2 and 4. Three features a person waits for, and one a job writes for a game."
      >
        <div className="space-y-4">
          <section className="space-y-1.5" aria-labelledby="gen-drafter">
            <h3 id="gen-drafter" className="text-sm font-medium">
              Event description drafter
            </h3>
            <PromptStatus
              configKey="event.ai_draft_prompt_key"
              settings={settings}
              registered={registered}
              what="POST /events/ai-generate"
            />
            <p className="text-xs text-foreground-muted">
              The capability §29 sells is <Key>event.ai_generate</Key>, a monthly quota the guard
              spends before the model is asked — so every failure hands the generation back and
              answers 503 rather than charging for nothing.
            </p>
          </section>

          <section className="space-y-1.5" aria-labelledby="gen-planner">
            <h3 id="gen-planner" className="text-sm font-medium">
              Event planner and gift suggestions
            </h3>
            <PromptStatus
              configKey="event.ai_plan_prompt_key"
              settings={settings}
              registered={registered}
              what="POST /events/:eventId/ai-plan"
            />
            <PromptStatus
              configKey="gift.suggest_prompt_key"
              settings={settings}
              registered={registered}
              what="GET /gifts/suggestions"
            />
            <p className="text-xs text-foreground-muted">
              Both <strong>suggest and write nothing</strong>, and both pick by tag from candidates
              they were offered, so nothing invented survives. There is no &ldquo;apply this
              plan&rdquo; route: applying it means three modules&rsquo; own writes, each with its
              own lock and its own refusal (PRD §12 q587). The planner spends{' '}
              <Key>event.ai_generate</Key> — the same quota the drafter does, because §29 sells
              &ldquo;AI events&rdquo; once.
            </p>
          </section>

          <section className="space-y-1.5" aria-labelledby="gen-banter">
            <h3 id="gen-banter" className="text-sm font-medium">
              RPS trash-talk bot
            </h3>
            <PromptStatus
              configKey="rps.trash_talk_prompt_key"
              settings={settings}
              registered={registered}
              what="the line on a resolved cycle"
            />
            <p className="text-xs text-foreground-muted">
              One generated line per resolved cycle, written by a job and shown to{' '}
              <strong>both</strong> seats. Platform copy, never a message one player composes for
              the other — an emote is an id precisely so the room is not an unmoderated chat channel
              (PRD §12 q340). The model is shown a scoreboard with no name in it. Its three rows —{' '}
              <Key>rps.trash_talk_prompt_key</Key>, <Key>rps.trash_talk_timeout_ms</Key> and{' '}
              <Key>rps.trash_talk_max_length</Key> — are edited with the rest of the{' '}
              <span className="font-mono">rps.</span> family at{' '}
              <EditorLink href={AI_RULE_EDITORS.rps}>Games ▸ Rules</EditorLink>.
            </p>
          </section>
        </div>
      </Panel>

      <FlagStates flags={AI_CONSOLES.generation.flags} result={flags} />

      <GrantList grants={AI_CONSOLES.generation.grants}>
        <p className="text-sm text-foreground-muted">
          One cell for four features. §29&rsquo;s matrix sells &ldquo;AI events&rdquo; once, and a
          new key for the planner, for gift suggestions or for the bot would refuse <em>every</em>{' '}
          account at <span className="font-mono">can()</span>&rsquo;s{' '}
          <span className="font-mono">plan</span> step rather than gate anything — so each of those
          three is gated by a flag instead, and by nothing else.
        </p>
      </GrantList>

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={AI_CONSOLES.generation.keys}
        emptyMessage="None of these keys is catalogued, which means the config seed has not been run against this database."
      />

      {section === undefined || session === undefined ? null : (
        <Panel title="Sections">
          <SectionIndex section={section} session={session} />
        </Panel>
      )}
    </>
  );
}
