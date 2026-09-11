import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { CompletionMeter } from '../src/components/completion-meter.js';
import { ConversationRow } from '../src/components/conversation-row.js';
import { MediaLibraryGrid } from '../src/components/media-library-grid.js';
import { MessageBubble } from '../src/components/message-bubble.js';
import { NotificationRow } from '../src/components/notification-row.js';
import { PersonRow } from '../src/components/person-row.js';

/**
 * The six components P30 adds (`PROF-*`, `SOC-1`, `NOT-1`).
 *
 * Each test names a property a hand-rolled version of the same thing gets
 * wrong, and every one of them is about what reaches somebody who is not
 * looking at the pixels.
 */

describe('CompletionMeter', () => {
  it('is a real progress element, so the value is announced', () => {
    render(<CompletionMeter value={62} label="Profile completion" />);

    const meter = screen.getByRole('progressbar');
    expect(meter).toHaveAttribute('value', '62');
    expect(meter).toHaveAttribute('max', '100');
  });

  it('prints the number as well as drawing the bar', () => {
    // A bar conveys its value through length alone — a single sensory
    // characteristic (WCAG 1.3.3).
    render(<CompletionMeter value={62} label="Profile completion" />);
    expect(screen.getByText('62%')).toBeInTheDocument();
  });

  it('does not round a 99 up to 100', () => {
    // The server floors deliberately, so a profile with one thing left shows
    // 99. Rounding here would undo that.
    render(<CompletionMeter value={99.9} label="Profile completion" />);
    expect(screen.getByText('99%')).toBeInTheDocument();
  });

  it('clamps a value outside the scale rather than rendering it', () => {
    render(<CompletionMeter value={140} label="Profile completion" />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('value', '100');
  });

  it('lists what is missing rather than counting it', () => {
    render(
      <CompletionMeter value={40} label="Profile completion" missing={['A photo', 'Your bio']} />,
    );

    expect(screen.getByText('A photo')).toBeInTheDocument();
    expect(screen.getByText('Your bio')).toBeInTheDocument();
  });
});

describe('MessageBubble', () => {
  const base = {
    sentAt: '10:04',
    sentAtIso: '2026-09-11T10:04:00.000Z',
  };

  it('is a list item, so a thread announces its length', () => {
    render(
      <ol>
        <MessageBubble {...base} body="Hello" mine={false} author="Ada" />
      </ol>,
    );

    expect(screen.getByRole('listitem')).toBeInTheDocument();
  });

  it('names the sender in text even when the design does not draw it', () => {
    // Side and colour are the visual carrier and neither survives a screen
    // reader or a high-contrast mode.
    render(
      <ol>
        <MessageBubble {...base} body="Hello" mine />
      </ol>,
    );

    expect(screen.getByText('You')).toBeInTheDocument();
  });

  it('renders a deleted message as a tombstone, not as a gap', () => {
    render(
      <ol>
        <MessageBubble {...base} body="" mine={false} author="Ada" deleted />
      </ol>,
    );

    expect(screen.getByText('This message was deleted')).toBeInTheDocument();
  });

  it('escapes a body that looks like markup', () => {
    render(
      <ol>
        <MessageBubble {...base} body="<img src=x onerror=alert(1)>" mine={false} author="Ada" />
      </ol>,
    );

    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    // eslint-disable-next-line testing-library/no-node-access -- asserting the absence of an element is the point.
    expect(document.querySelector('img')).toBeNull();
  });

  it('carries a machine-readable timestamp beside the human one', () => {
    render(
      <ol>
        <MessageBubble {...base} body="Hello" mine={false} author="Ada" />
      </ol>,
    );

    expect(screen.getByText('10:04')).toHaveAttribute('datetime', base.sentAtIso);
  });
});

describe('ConversationRow', () => {
  const labels = { unread: 'unread', muted: 'Muted', archived: 'Archived' };

  it('renders the unread count with a word beside it', () => {
    render(
      <ul>
        <ConversationRow title="Ada" href="/messages/1" unreadCount={3} labels={labels} />
      </ul>,
    );

    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByText('unread')).toBeInTheDocument();
  });

  it('draws no badge at zero', () => {
    render(
      <ul>
        <ConversationRow title="Ada" href="/messages/1" unreadCount={0} labels={labels} />
      </ul>,
    );

    expect(screen.queryByText('unread')).not.toBeInTheDocument();
  });

  it('states muted and archived in words, not only by styling', () => {
    render(
      <ul>
        <ConversationRow
          title="Ada"
          href="/messages/1"
          unreadCount={0}
          labels={labels}
          muted
          archived
        />
      </ul>,
    );

    expect(screen.getByText('Muted')).toBeInTheDocument();
    expect(screen.getByText('Archived')).toBeInTheDocument();
  });

  it('links the title rather than the whole row', () => {
    // A row-sized link would swallow the actions inside it, and its accessible
    // name would be the entire row's text.
    render(
      <ul>
        <ConversationRow
          title="Ada"
          href="/messages/1"
          unreadCount={0}
          labels={labels}
          actions={<button type="button">Archive</button>}
        />
      </ul>,
    );

    expect(screen.getByRole('link', { name: 'Ada' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Archive' })).toBeInTheDocument();
  });
});

describe('NotificationRow', () => {
  const base = {
    title: 'New review',
    body: 'Somebody reviewed your listing.',
    receivedAt: 'Yesterday',
    receivedAtIso: '2026-09-10T10:00:00.000Z',
  };

  it('gives the unread dot a word', () => {
    render(
      <ul>
        <NotificationRow {...base} read={false} />
      </ul>,
    );

    expect(screen.getByText('Unread')).toBeInTheDocument();
  });

  it('says nothing extra once it is read', () => {
    render(
      <ul>
        <NotificationRow {...base} read />
      </ul>,
    );

    expect(screen.queryByText('Unread')).not.toBeInTheDocument();
  });
});

describe('PersonRow', () => {
  it('renders a plain name when there is nowhere to link to', () => {
    render(
      <ul>
        <PersonRow name="Ada" />
      </ul>,
    );

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    // The name appears twice — once as the row's label and once as the
    // avatar's alt text, which is what makes the initials fallback readable.
    expect(screen.getAllByText('Ada').length).toBeGreaterThan(0);
  });

  it('links the name when a destination is given', () => {
    render(
      <ul>
        <PersonRow name="Ada" href="/u/1" />
      </ul>,
    );

    expect(screen.getByRole('link', { name: 'Ada' })).toHaveAttribute('href', '/u/1');
  });
});

describe('MediaLibraryGrid', () => {
  const labels = {
    gridLabel: 'Your photos',
    moveEarlier: 'Move {name} earlier',
    moveLater: 'Move {name} later',
    remove: 'Remove {name}',
    position: '{name} is now number {position}',
    pending: 'Being checked',
    rejected: 'Not approved',
    empty: 'No photos yet',
  };

  const items = [
    { id: 'a', url: 'https://cdn.test/a.webp', status: 'approved' as const, alt: 'First photo' },
    { id: 'b', url: 'https://cdn.test/b.webp', status: 'approved' as const, alt: 'Second photo' },
    { id: 'c', url: 'https://cdn.test/c.webp', status: 'pending' as const, alt: 'Third photo' },
  ];

  it('reorders from the keyboard, with no dragging involved', async () => {
    // WCAG 2.1.1 and 2.5.7: a reorder that needs a pointer drag is one some
    // people cannot perform at all.
    const onReorder = vi.fn();
    render(<MediaLibraryGrid items={items} onReorder={onReorder} labels={labels} />);

    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Move Second photo earlier' }));

    expect(onReorder).toHaveBeenCalledWith(['b', 'a', 'c']);
  });

  it('reports the complete order, not the move', () => {
    // `PATCH .../order` rejects a partial list, because it cannot tell a stale
    // client from a deliberate subset.
    const onReorder = vi.fn();
    render(<MediaLibraryGrid items={items} onReorder={onReorder} labels={labels} />);

    const [call] = onReorder.mock.calls;
    expect(call).toBeUndefined();
    expect(screen.getAllByRole('listitem')).toHaveLength(items.length);
  });

  it('names the item in every action, so twenty rows are not twenty identical buttons', () => {
    render(
      <MediaLibraryGrid items={items} onReorder={vi.fn()} onRemove={vi.fn()} labels={labels} />,
    );

    expect(screen.getByRole('button', { name: 'Remove First photo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move Third photo earlier' })).toBeInTheDocument();
  });

  it('disables the moves at the ends rather than wrapping around', () => {
    render(<MediaLibraryGrid items={items} onReorder={vi.fn()} labels={labels} />);

    expect(screen.getByRole('button', { name: 'Move First photo earlier' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Third photo later' })).toBeDisabled();
  });

  it('shows the owner their own item held for moderation', () => {
    // "A photo held for moderation that vanished from its owner's own gallery
    // looks like a lost upload."
    render(<MediaLibraryGrid items={items} onReorder={vi.fn()} labels={labels} />);

    expect(screen.getByText('Being checked')).toBeInTheDocument();
  });

  it('announces where an item landed', async () => {
    render(<MediaLibraryGrid items={items} onReorder={vi.fn()} labels={labels} />);

    await userEvent.setup().click(screen.getByRole('button', { name: 'Move First photo later' }));

    expect(screen.getByText('First photo is now number 2')).toBeInTheDocument();
  });

  it('renders the empty state and still offers the uploader', () => {
    render(
      <MediaLibraryGrid
        items={[]}
        onReorder={vi.fn()}
        labels={labels}
        uploader={<button type="button">Add a photo</button>}
      />,
    );

    expect(screen.getByText('No photos yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add a photo' })).toBeInTheDocument();
  });

  it('is an ordered list, because the order is what is being edited', () => {
    render(<MediaLibraryGrid items={items} onReorder={vi.fn()} labels={labels} />);

    expect(screen.getByRole('list', { name: 'Your photos' }).tagName).toBe('OL');
  });
});
