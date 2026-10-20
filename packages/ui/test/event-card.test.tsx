import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Badge } from '../src/components/badge.js';
import { EventCard } from '../src/components/event-card.js';

const base = { id: 'e1', title: 'Ramen night', when: 'Fri 20 Sep · 20:00' };

describe('EventCard — slots for a caller in another language (TASK-117i)', () => {
  it('keeps the kit’s own eyebrow and state badge when given neither slot', () => {
    render(<EventCard event={{ ...base, kind: 'meetup', state: 'Sent' }} href="/events/e1" />);
    expect(screen.getByText('Meetup Event')).toHaveClass('text-ember-300');
    expect(document.querySelector('[data-state="Sent"]')).not.toBeNull();
    const link = screen.getByRole('link', { name: 'Ramen night' });
    expect(link).toHaveAttribute('href', '/events/e1');
    // The base `a` rule paints links ember; over the scrim the title keeps the bone it inherits.
    expect(link).toHaveClass('text-inherit', 'hover:text-inherit');
  });

  it('draws the caller’s words for the kind, coloured by the kind', () => {
    render(<EventCard event={{ ...base, kind: 'date' }} kindLabel="Cita" />);
    expect(screen.getByText('Cita')).toHaveClass('text-uv');
    expect(screen.queryByText('Date Event')).toBeNull();
  });

  it('names a kind the kit does not pair only by its label, in a neutral colour', () => {
    render(<EventCard event={base} kindLabel="Standard event" />);
    expect(screen.getByText('Standard event')).toHaveClass('text-bone');
  });

  it('draws no eyebrow and no badge for an event with no kind, label or state', () => {
    const { container } = render(<EventCard event={base} />);
    expect(container.querySelector('.type-label')).toBeNull();
    expect(container.querySelector('[data-slot="badge"], [data-state]')).toBeNull();
  });

  it('puts the caller’s badge where the state badge goes, above the stretched link', () => {
    render(
      <EventCard
        event={{ ...base, state: 'Confirmed' }}
        href="/events/e1"
        badge={<Badge size="sm">Publicado</Badge>}
      />,
    );
    const badge = screen.getByText('Publicado');
    expect(badge.closest('.z-10')).not.toBeNull();
    // The slot replaces the state badge rather than sitting beside it.
    expect(document.querySelector('[data-state="Confirmed"]')).toBeNull();
  });
});
