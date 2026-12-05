import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CREATE_KINDS } from '@jeiger/contracts';

import { EventKindBadge } from '@/components/events/event-kind-badge';

/** TASK-263 (`EVT-24`, q1486): each of the four Create Event entries names itself. */
describe('EventKindBadge', () => {
  it.each(CREATE_KINDS)('draws %s with its label and kind', (kind) => {
    render(<EventKindBadge kind={kind} label={`label-${kind}`} />);
    const badge = screen.getByTestId('event-kind');
    expect(badge).toHaveTextContent(`label-${kind}`);
    expect(badge).toHaveAttribute('data-kind', kind);
  });
});
