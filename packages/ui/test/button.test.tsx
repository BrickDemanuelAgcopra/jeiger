import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Button, buttonVariants } from '../src/components/button.js';
import { cardVariants } from '../src/components/card.js';
import {
  glassChrome,
  glassControl,
  glassFrameOff,
  glassPanel,
  glassRim,
  glassSurface,
} from '../src/lib/glass.js';

/** The backdrop-filter utilities in a class list. */
function backdrop(classes: string): string[] {
  return classes.split(/\s+/u).filter((name) => name.startsWith('backdrop-'));
}

describe('Button', () => {
  it('renders a button with its label as the accessible name', () => {
    render(<Button>Send invitations</Button>);
    expect(screen.getByRole('button', { name: 'Send invitations' })).toBeInTheDocument();
  });

  it('applies the default variant and size', () => {
    render(<Button>Play</Button>);
    const button = screen.getByRole('button', { name: 'Play' });
    // Glass v2 (ADR-012 §6): the primary is the ember action colour as a glass
    // plate, with no backdrop filter in the flow (TASK-117u4).
    expect(button).toHaveClass('bg-glass-brand', 'border-glass-brand-border', 'jg-glass');
    expect(button).not.toHaveClass('backdrop-blur-glass');
    expect(button).toHaveClass('h-10');
  });

  it('lets className override a conflicting default rather than duplicating it', () => {
    render(<Button className="h-14">Challenge</Button>);
    const button = screen.getByRole('button', { name: 'Challenge' });
    expect(button).toHaveClass('h-14');
    expect(button).not.toHaveClass('h-10');
  });

  it('keeps disabled semantics, not just the disabled look', () => {
    render(<Button disabled>Confirm</Button>);
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled();
  });

  it('forwards arbitrary button attributes', () => {
    render(
      <Button type="submit" aria-describedby="cost-share-hint">
        Accept
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Accept' });
    expect(button).toHaveAttribute('type', 'submit');
    expect(button).toHaveAttribute('aria-describedby', 'cost-share-hint');
  });

  describe('asChild', () => {
    it('renders the child element instead of a button, keeping the styles', () => {
      // A navigation target must stay a link: a <button> that navigates breaks
      // the "go somewhere" vs "do something" contract for assistive tech.
      render(
        <Button asChild variant="link">
          <a href="/events/123">View event</a>
        </Button>,
      );

      const link = screen.getByRole('link', { name: 'View event' });
      expect(link).toHaveAttribute('href', '/events/123');
      // The imported system has a dedicated link colour (ember-300 on dark,
      // ember-700 on light) rather than reusing the action colour.
      expect(link).toHaveClass('text-link');
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });
  });

  describe('buttonVariants', () => {
    it('always emits a visible focus indicator (WCAG 2.4.7)', () => {
      for (const variant of [
        'primary',
        'uv',
        'secondary',
        'outline',
        'ghost',
        'danger',
        'glass',
        'link',
      ] as const) {
        expect(buttonVariants({ variant })).toContain('focus-visible:ring-2');
      }
    });

    it('makes every variant but link a glass control (ADR-012 §6 Glass v2)', () => {
      // Owner, 2026-10-21: "the floating glass outline ... in all the buttons of all pages".
      for (const variant of [
        'primary',
        'uv',
        'secondary',
        'outline',
        'ghost',
        'danger',
        'glass',
      ] as const) {
        const classes = buttonVariants({ variant }).split(/\s+/u);
        for (const name of glassControl.split(' ')) expect(classes, variant).toContain(name);
      }
      expect(buttonVariants({ variant: 'link' })).not.toContain('backdrop-blur-glass');
      expect(cardVariants({ variant: 'glass' })).toContain(glassPanel);
      expect(glassSurface).toContain('border-glass-border');
      expect(glassSurface).toContain('bg-(image:--gradient-glass-lens)');
      expect(glassSurface).toContain('jg-glass');
    });

    it('keeps the backdrop filter out of every in-flow recipe and in glassChrome alone (TASK-117u4)', () => {
      // A backdrop layer per in-flow panel and control starved Linux WebKit
      // of animation frames; only chrome content scrolls under is blurred.
      expect(backdrop(glassSurface)).toStrictEqual([]);
      expect(backdrop(glassControl)).toStrictEqual([]);
      expect(backdrop(glassChrome)).toStrictEqual(['backdrop-blur-glass', 'backdrop-saturate-160']);
      expect(glassChrome.split(' ').filter((name) => !name.startsWith('backdrop-'))).toStrictEqual(
        glassSurface.split(' '),
      );
      for (const variant of [
        'primary',
        'uv',
        'secondary',
        'outline',
        'ghost',
        'danger',
        'glass',
      ] as const) {
        expect(backdrop(buttonVariants({ variant })), variant).toStrictEqual([]);
      }
      expect(backdrop(cardVariants({ variant: 'glass' }))).toStrictEqual([]);
      expect(backdrop(glassPanel)).toStrictEqual([]);
      const chrome = cardVariants({ variant: 'chrome' }).split(/\s+/u);
      for (const name of glassChrome.split(' ')) expect(chrome).toContain(name);
    });

    it('bakes a panel’s inner light and drop into the frame, with no runtime box-shadow (TASK-117u4)', () => {
      // Linux WebKit re-blurred every box-shadow on each repaint; the frame is
      // a cached border-image of the same stack (`jg-glass-frame`).
      const panel = cardVariants({ variant: 'glass' }).split(/\s+/u);
      expect(panel).toContain('jg-glass-frame');
      expect(panel.filter((name) => /^(?:inset-)?shadow-/u.test(name))).toStrictEqual([]);
      // Same glass as the surface otherwise: everything but its runtime inner light.
      expect(glassPanel.split(' ').filter((name) => name !== 'jg-glass-frame')).toStrictEqual(
        glassSurface.split(' ').filter((name) => name !== 'inset-shadow-glass'),
      );
      // Off again, the painted border and the runtime inner light are back.
      expect(glassFrameOff).toContain('[border-image-source:none]');
      expect(glassFrameOff).toContain('inset-shadow-glass');
    });

    it('gives each accent its own liquid rim and inner light (Liquid glass v3)', () => {
      expect(buttonVariants({ variant: 'primary' })).toContain(glassRim.brand);
      expect(buttonVariants({ variant: 'primary' })).toContain('inset-shadow-glass-brand');
      expect(buttonVariants({ variant: 'primary' })).toContain('shadow-glass-ember');
      expect(buttonVariants({ variant: 'uv' })).toContain(glassRim.uv);
      expect(buttonVariants({ variant: 'uv' })).toContain('inset-shadow-glass-uv');
      expect(buttonVariants({ variant: 'danger' })).toContain(glassRim.danger);
      for (const variant of ['secondary', 'outline', 'ghost', 'glass'] as const) {
        const classes = buttonVariants({ variant });
        expect(classes, variant).toContain('inset-shadow-glass');
        expect(classes, variant).toContain('bg-glass-control');
        // The neutral rim is the kit stylesheet's default; no variable is set.
        expect(classes, variant).not.toContain('--glass-rim');
      }
    });

    it('never filters, displaces or hover-scales a label (owner: "without distorting the text")', () => {
      // Liquid glass is light only: no `filter` utility, no SVG filter url and
      // no hover scale on any variant; the only transform on a label is the
      // 1px hover lift and the press scale (1 under reduced motion).
      const filter =
        /^(?:[\w-]+:)*-?(?:blur|filter|drop-shadow|brightness|contrast|saturate|hue-rotate|invert|sepia|grayscale)(?:-|$)/u;
      for (const variant of [
        'primary',
        'uv',
        'secondary',
        'outline',
        'ghost',
        'danger',
        'glass',
        'link',
      ] as const) {
        const classes = buttonVariants({ variant }).split(/\s+/u);
        expect(
          classes.filter((name) => filter.test(name)),
          variant,
        ).toStrictEqual([]);
        expect(classes.join(' '), variant).not.toContain('url(');
        expect(
          classes.filter((name) => /hover:scale/u.test(name)),
          variant,
        ).toStrictEqual([]);
      }
    });

    it('pairs every background with a foreground token', () => {
      expect(buttonVariants({ variant: 'primary' })).toContain('text-brand-foreground');
      expect(buttonVariants({ variant: 'uv' })).toContain('text-uv-foreground');
      expect(buttonVariants({ variant: 'danger' })).toContain('text-danger-foreground');
    });

    it('offers both of the imported accents as separate variants', () => {
      // Ember is action, UV is Date Mode and anything the system itself does.
      expect(buttonVariants({ variant: 'primary' })).toContain('bg-brand');
      expect(buttonVariants({ variant: 'uv' })).toContain('bg-uv');
    });
  });
});
