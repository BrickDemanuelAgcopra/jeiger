/**
 * AI ▸ Profile/Photo Guidance (`AI-1`, `PROF-4`, feature map §2, §33, §40 ·
 * P84d).
 *
 * P84c's personal family: profile guidance, photo feedback and Best Photo.
 * Feature map §2 gives all three one row and §29 gives them one cell, so they
 * are one capability (`photo.insights`) behind one flag (`ai_photo_feedback`)
 * and they are configured together here.
 *
 * ## The subject is the person asking, and the screen says what that does not buy
 *
 * These are the only AI features whose subject is the reader, which is what
 * makes sending somebody's bio and photographs to a vendor defensible. It does
 * **not** extend to everything they wrote: ethnicity, orientation, religion and
 * political views are values a profile hides by default in this deployment's own
 * jurisdictions, and "advise me on my profile" is not consent to send them
 * somewhere else. So the guidance prompt is offered field **keys** and whether
 * they are answered — never the answers.
 *
 * ## Best Photo is advice and there is nothing for it to write to
 *
 * `media` carries a position and neither it nor `profiles` marks a primary
 * photo, so the suggestion is advice and the owner reorders their own gallery
 * through the route that already has the rules (PRD §12 q594). Adding a column
 * so a suggestion could apply itself would make a machine's opinion part of the
 * profile's state.
 *
 * ## Cohorts needed no code
 *
 * §2 and §33 both say "cohorts/experiments", and that is the flag system's
 * `beta` state plus `targeting.cohort` — an administrator's list, edited at
 * System ▸ Feature Flags like any other targeting.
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

export const metadata: Metadata = { title: 'Profile/Photo Guidance' };

export default async function AiProfileGuidancePage(): Promise<React.JSX.Element> {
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
        title="Profile/Photo Guidance"
        description="Advice about somebody's own profile and their own photographs. One flag, one plan cell and two prompts — and the only AI features on the platform whose subject is the person asking."
      />

      <CapabilityPanel status={status} only={['chat', 'vision']} />

      <Panel title="Profile guidance" description="POST /me/profile/ai-guidance.">
        <div className="space-y-3">
          <PromptStatus
            configKey="profile.guidance_prompt_key"
            settings={settings}
            registered={registered}
            what="profile guidance"
          />
          <p className="text-sm text-foreground-muted">
            Advice about an <strong>area</strong> of a profile, and the areas are the completion
            engine&rsquo;s own elements — <span className="font-mono">bio</span>,{' '}
            <span className="font-mono">photo</span>,{' '}
            <span className="font-mono">field.&lt;key&gt;</span>. A tip about an area that was not
            offered is dropped; an answer with nothing left is not an answer. The heading beside a
            tip is <strong>the platform&rsquo;s name for that area</strong>, never the model&rsquo;s
            wording of it, or the screen reads as two products.
          </p>
          <p className="text-xs text-warning">
            The prompt is offered field <strong>keys</strong> and whether they are answered, never
            the answers — and the sensitive four (ethnicity, orientation, religion, political views)
            are values a profile hides by default here. Somebody asking for advice on their profile
            has not consented to those being sent to a vendor.
          </p>
        </div>
      </Panel>

      <Panel
        title="Photo feedback and Best Photo"
        description="POST /me/profile/ai-photo-insights."
      >
        <div className="space-y-3">
          <PromptStatus
            configKey="profile.photo_insights_prompt_key"
            settings={settings}
            registered={registered}
            what="photo feedback and Best Photo"
          />
          <p className="text-sm text-foreground-muted">
            The first caller of <span className="font-mono">vision()</span> — see{' '}
            <EditorLink href="/ai/vision">AI ▸ Vision</EditorLink> for what sending photographs to a
            vendor means, including that <strong>nothing about an image is scrubbed</strong>. How
            many go in one call is <Key>profile.photo_insights_max</Key> below, under{' '}
            <Key>ai.max_images_per_call</Key>, and both <em>refuse</em> rather than truncate.
          </p>
          <p className="text-sm text-foreground-muted">
            The two halves fail independently: a model that ranked the photographs usefully and
            wrote no notes still ranked them. A{' '}
            <strong>best photo with no reason is dropped</strong> rather than shown — &ldquo;this
            one&rdquo; is not feedback, and the feedback is what{' '}
            <span className="font-mono">PROF-4</span> sells.
          </p>
          <p className="text-xs text-foreground-muted">
            Best Photo is <strong>advisory</strong>. There is no primary-photo column and no apply
            route (PRD §12 q594): the surface highlights a photograph and the owner reorders their
            own gallery through the route that already has the rules.
          </p>
        </div>
      </Panel>

      <Panel title="Cohorts" description="Feature map §2 and §33's word, and it needed no code.">
        <p className="text-sm text-foreground-muted">
          A cohort is the flag&rsquo;s <span className="font-mono">beta</span> state plus{' '}
          <span className="font-mono">targeting.cohort</span> — an invite list an administrator
          writes at <EditorLink href={AI_RULE_EDITORS.flags}>System ▸ Feature Flags</EditorLink>,
          the way <span className="font-mono">bee_pilot</span> is. §37 writes this flag as{' '}
          <span className="font-mono">ai_photo_feedback.US</span>; the region is{' '}
          <span className="font-mono">targeting.countries</span> and not part of the key, because a
          key per country cannot express a rollout and multiplies with every new market.
        </p>
      </Panel>

      <AiConsoleRules
        console="profile-photo-guidance"
        settings={settings}
        flags={flags}
        canEdit={can(session, 'permission.config.edit')}
        grantNote={
          <p className="text-sm text-foreground-muted">
            A <strong>boolean</strong> capability: it grants or it does not, and there is no monthly
            allowance behind it. So the prompt row&rsquo;s own <Key>daily_limit</Key> is the only
            per-account ceiling a vision call has, and it is unset (PRD §12 q593). No plan grants
            this on a fresh database, which is why both routes answer{' '}
            <span className="font-mono">available: false</span> until somebody prices it.
          </p>
        }
      />
    </>
  );
}
