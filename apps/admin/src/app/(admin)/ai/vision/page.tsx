/**
 * AI ▸ Vision (`AI-1`, feature map §22, §33, §40 · P84d, P85e).
 *
 * P55's rule says a child whose feature is a later task names that task rather
 * than rendering an empty table. This child is **half** built, so it does both.
 *
 * ## What P85e changed here, and why it is mostly a correction
 *
 * P84d wrote that "Menu Vision, photo recognition and the response-quality
 * badges are TASK-085's". Two thirds of that was wrong, and the kind of wrong a
 * console is uniquely good at hiding: a panel naming a task is read by an
 * operator as a promise, and nobody checks a promise against `Pending_Tasks.md`.
 *
 * - **Menu Vision is TASK-098's.** Its flag and its feature key have been
 *   catalogued and seeded off since P08, and `MEDIA_DETECTORS` deliberately
 *   does not list it — this pipeline makes no decision about a menu photograph.
 *   P98a built the API (a draft a person reviews, the owner's plan asked), and
 *   P98c made it the third caller drawn below: its switches stay on this
 *   page's console, its rows on Restaurants ▸ Menus/Ordering.
 * - **Photo recognition arrived**, as P85a's media detectors: nudity, weapon,
 *   QR code, celebrity and the dish labels, one `vision()` call per item. So
 *   that panel is no longer a promise; it is a second caller, and it is drawn.
 * - **Response-quality badges belong to nobody.** `ServiceMetrics.qualityScore`
 *   is `null` and no document says what would set it, so the panel names PRD
 *   §12 q526 rather than a task that does not own it.
 *
 * ## The two rules a reviewer should not have to go and find
 *
 * `vision()` is `run()` with pixels, and it carries the same four gates. Two
 * details of it are decisions rather than mechanics, and both belong on this
 * screen because an operator setting `ai.max_images_per_call` will otherwise
 * assume the opposite of each:
 *
 * - the capability is named by the **caller**, not by the prompt row — a row's
 *   own capability would let one typo send photographs to the chat vendor;
 * - the image ceiling **refuses** rather than truncating, because a call that
 *   quietly dropped half the photographs would answer about the ones it kept
 *   and say nothing about that.
 *
 * And the one that is easy to assume and wrong: **nothing about an image is
 * scrubbed.** `scrubPii` reads text. What a model is shown is entirely the
 * caller's decision.
 */

import type { Metadata } from 'next';

import { AiConsoleRules, CapabilityPanel, PlannedPanel } from '@/components/ai/ai-panels';
import { EditorLink, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel } from '@/components/panel';
import { can } from '@/lib/operator';
import { aiStatus } from '@/lib/server/ai';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Vision' };

export default async function AiVisionPage(): Promise<React.JSX.Element> {
  const [session, status, settings, flags] = await Promise.all([
    currentSession(),
    aiStatus(),
    listConfig(),
    listFlags(),
  ]);

  return (
    <>
      <PageHeader
        title="Vision"
        description="Prompts sent with photographs. Three callers: a person asking about their own pictures, the detectors that look at everybody's, and a restaurant reading its own menu."
      />

      <CapabilityPanel status={status} only={['vision']} />

      <Panel
        title="What sending a photograph to a vendor means here"
        description="Three rules that are decisions rather than mechanics."
      >
        <ul className="space-y-2 text-sm text-foreground-muted">
          <li>
            <strong>The caller names the capability, never the prompt row.</strong> A row that named
            its own would let one typo send photographs to the chat vendor, which is a different
            company under a different contract.
          </li>
          <li>
            <strong>
              <Key>ai.max_images_per_call</Key> refuses; it does not truncate.
            </strong>{' '}
            A call that quietly dropped half the photographs would answer about the ones it kept and
            say nothing about that — the same reason nothing generated is ever cut mid-sentence.
          </li>
          <li>
            <strong>Nothing about an image is scrubbed.</strong>{' '}
            <span className="font-mono">scrubPii</span> reads text, so the guardrails that redact a
            phone number out of a prompt do nothing at all to a photograph of one. What a model is
            shown is wholly the caller&rsquo;s decision &mdash; which mattered little while the one
            caller sent a person their own pictures, and matters a great deal now that the detectors
            send everybody&rsquo;s.
          </li>
        </ul>
      </Panel>

      <Panel
        title="The three callers"
        description="One sends a person their own photographs back, one sends everybody's, and one a restaurant's menu."
      >
        <ul className="space-y-3 text-sm text-foreground-muted">
          <li>
            <strong className="text-foreground">Profile photo feedback and Best Photo</strong>,
            behind <Key>photo.insights</Key>, configured at{' '}
            <EditorLink href="/ai/profile-photo-guidance">AI ▸ Profile/Photo Guidance</EditorLink>.
            A person asking about their own photographs, which is what makes sending them defensible
            at all.
          </li>
          <li>
            <strong className="text-foreground">The media detectors</strong> — the Private Detector,
            weapon, QR code and celebrity recognition, plus the dish labels — one call per uploaded
            item, configured at <EditorLink href="/ai/safety-models">AI ▸ Safety Models</EditorLink>
            . This one is different in kind: the pictures are <em>everybody&rsquo;s uploads</em>,
            including photographs of people who have no JEIGER account and have agreed to nothing,
            which is why it ships behind four independent switches rather than one.
          </li>
          <li data-testid="vision-menu-vision">
            <strong className="text-foreground">Menu Vision</strong>, behind the{' '}
            <Key>menu_vision</Key> flag and grant listed below (the grant asked of the restaurant{' '}
            <em>owner&rsquo;s</em> plan), configured at{' '}
            <EditorLink href="/restaurants/menus-ordering">Restaurants ▸ Menus/Ordering</EditorLink>
            . A photograph already in the listing&rsquo;s gallery is read into a <em>draft</em> a
            person reviews before anything is published. Its prompt,{' '}
            <span className="font-mono">menu.vision_prompt_key</span>, ships unregistered, so no
            menu reaches a vendor until somebody writes it. It is deliberately not one of the media
            detectors: this pipeline makes no decision about a menu photograph.
          </li>
        </ul>
      </Panel>

      <PlannedPanel title="Response-quality badges" question="PRD §12 q526">
        A score for how well a business answers the people who write to it.{' '}
        <span className="font-mono">ServiceMetrics.qualityScore</span> is{' '}
        <span className="font-mono">null</span> and no document says what would set it — not which
        signals, not the scale, not what a badge would say. There is no task here to name, and
        naming the nearest plausible one would send an operator to read a task that does not own it.
      </PlannedPanel>

      <PlannedPanel title="Photo recognition for a Request-a-Quote project" question="PRD §12 q526">
        Feature map §21&rsquo;s &ldquo;AI photo recognition&rdquo; would read the photographs on a
        project and suggest a category. It is a different question from moderation — what is in this
        picture, rather than may it be shown — and a project&rsquo;s photographs are read by no
        model today.
      </PlannedPanel>

      <AiConsoleRules
        console="vision"
        settings={settings}
        flags={flags}
        canEdit={can(session, 'permission.config.edit')}
        grantNote={
          <p className="text-sm text-foreground-muted">
            <Key>menu_vision</Key> gates Menu Vision&rsquo;s import (P98a), asked of the restaurant
            owner&rsquo;s plan. <Key>photo.insights</Key>, the capability that <em>is</em> read, is
            priced on AI ▸ Profile/Photo Guidance; the media detectors are priced by nobody, because
            §29 sells no tier of moderation and a feature key invented for it would refuse every
            account at <span className="font-mono">can()</span>&rsquo;s plan step.
          </p>
        }
      />
    </>
  );
}
