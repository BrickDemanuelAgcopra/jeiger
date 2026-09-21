/**
 * AI ▸ Vision (`AI-1`, feature map §22, §33, §40 · P84d).
 *
 * P55's rule says a child whose feature is a later task names that task rather
 * than rendering an empty table. This child is **half** built, so it does both:
 * P84c gave `AiEnginePort` a `vision()` and photo feedback is its one caller,
 * which means there is a real capability to report and a real ceiling to show;
 * Menu Vision, photo recognition and the response-quality badges are TASK-085's
 * and are named rather than drawn.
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
        description="Prompts sent with photographs. One caller today — profile photo feedback — and the vendor rules every later one will inherit."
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
            shown is the caller&rsquo;s decision, and the only caller today sends the owner&rsquo;s
            own photographs back to them.
          </li>
        </ul>
      </Panel>

      <Panel
        title="The one caller"
        description="Profile photo feedback and Best Photo, behind photo.insights."
      >
        <p className="text-sm text-foreground-muted">
          Configured at{' '}
          <EditorLink href="/ai/profile-photo-guidance">AI ▸ Profile/Photo Guidance</EditorLink>,
          where its prompt, its timeout and its own image ceiling live. It is a person asking about
          their own photographs, which is what makes sending them defensible at all.
        </p>
      </Panel>

      <PlannedPanel title="Menu Vision" task="TASK-085">
        Importing a restaurant menu from a photograph. <Key>menu_vision</Key> is catalogued and
        seeded off, and §29 sells the cell below, so the capability can be priced and staged before
        the feature exists — but nothing reads either yet.
      </PlannedPanel>

      <PlannedPanel
        title="Photo recognition, moderation and response-quality badges"
        task="TASK-085"
      >
        The media detectors — Private Detector, the deception checks and the review-quality scorer —
        are TASK-085&rsquo;s, and will be the second caller of{' '}
        <span className="font-mono">vision()</span>. Their thresholds will appear at{' '}
        <EditorLink href="/ai/safety-models">AI ▸ Safety Models</EditorLink> rather than here.
      </PlannedPanel>

      <AiConsoleRules
        console="vision"
        settings={settings}
        flags={flags}
        canEdit={can(session, 'permission.config.edit')}
        grantNote={
          <p className="text-sm text-foreground-muted">
            Sold and unread. <Key>photo.insights</Key>, the capability that <em>is</em> read, is
            priced on AI ▸ Profile/Photo Guidance.
          </p>
        }
      />
    </>
  );
}
