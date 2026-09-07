import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Button, buttonVariants } from '../src/components/button.js';

describe('Button', () => {
  it('renders a button with its label as the accessible name', () => {
    render(<Button>Send invitations</Button>);
    expect(screen.getByRole('button', { name: 'Send invitations' })).toBeInTheDocument();
  });

  it('applies the default variant and size', () => {
    render(<Button>Play</Button>);
    const button = screen.getByRole('button', { name: 'Play' });
    expect(button).toHaveClass('bg-brand');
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
      // ember-600 on light) rather than reusing the action colour.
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
