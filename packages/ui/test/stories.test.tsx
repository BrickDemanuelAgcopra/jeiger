import { composeStories } from '@storybook/react-vite';
import { render } from '@testing-library/react';
import axe, { type AxeResults, type Result } from 'axe-core';
import type { ComponentType } from 'react';
import { describe, expect, it } from 'vitest';

import * as consumerWebKit from '../src/stories/consumer-web-kit.stories.js';
import * as core from '../src/stories/core.stories.js';
import * as events from '../src/stories/events.stories.js';
import * as feed from '../src/stories/feed.stories.js';
import * as forms from '../src/stories/forms.stories.js';
import * as rps from '../src/stories/rps.stories.js';
import * as tokens from '../src/stories/tokens.stories.js';

/**
 * Every story, twice over: a committed DOM snapshot and an axe audit.
 *
 * **The snapshot is regression, not review.** It captures the rendered markup
 * and its class lists, so a refactor that silently drops `aria-current`, swaps
 * a `<button>` for a `<div>`, or changes which token a surface names shows up
 * as a diff. It does *not* compare pixels — jsdom has no layout engine and no
 * webfonts. Pixel baselines belong with Playwright in P28, where a real browser
 * is already part of the toolchain (CLAUDE.md, Testing).
 *
 * **The axe audit is the accessibility floor.** These components are the base
 * for `apps/web`, `apps/business` and `apps/admin`, so a violation here is a
 * violation on every surface JEIGER ships. Storybook's a11y addon runs the same
 * checks interactively; this makes them a gate.
 */

const suites = {
  'Foundations/Tokens': tokens,
  'Core/Primitives': core,
  'Core/Forms': forms,
  'Feed/Discovery': feed,
  'Events/Cost sharing and invitations': events,
  'Game/Rock-Paper-Scissors': rps,
  'Kits/Consumer web': consumerWebKit,
} as const;

/**
 * Colour-contrast is skipped, and it has to be said why rather than quietly
 * turned off: axe computes contrast from resolved styles, and jsdom applies no
 * stylesheet at all — every element is black on transparent, so the rule
 * reports on a page that does not exist. Contrast is checked where it can
 * actually be measured: the Storybook a11y addon in a real browser, against the
 * compiled CSS.
 */
const AXE_OPTIONS: axe.RunOptions = {
  rules: { 'color-contrast': { enabled: false } },
  resultTypes: ['violations'],
};

function describeViolations(violations: readonly Result[]): string {
  return violations
    .map(
      (violation) =>
        `${violation.id} (${violation.impact ?? 'unknown'}): ${violation.help}\n` +
        violation.nodes.map((node) => `    ${node.html}`).join('\n'),
    )
    .join('\n');
}

for (const [title, module] of Object.entries(suites)) {
  // `composeStories` returns a mapped type whose values TypeScript widens to
  // `unknown` once `Object.entries` erases the keys. They are React components
  // — that is the contract of a composed story — so the assertion is narrowing
  // back to what the function already guarantees, not a claim about unknown data.
  const stories = composeStories(module) as unknown as Record<string, ComponentType>;

  describe(title, () => {
    for (const [name, Story] of Object.entries(stories)) {
      describe(name, () => {
        it('renders the markup it is committed to', () => {
          const { container } = render(<Story />);
          expect(container.firstChild).toMatchSnapshot();
        });

        it('has no accessibility violations', async () => {
          const { container } = render(<Story />);
          const results: AxeResults = await axe.run(container, AXE_OPTIONS);
          expect(describeViolations(results.violations), `${title} → ${name}`).toBe('');
        }, 30_000);
      });
    }
  });
}
