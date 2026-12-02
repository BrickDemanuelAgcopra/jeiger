import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { FeedProduct } from '@jeiger/contracts';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { ProductCard } from '../src/components/product-card.js';

/**
 * `HOME-2` and `HOME-3`, as behaviour rather than as markup.
 *
 * The story snapshot already covers what the card *renders*. This covers what
 * it *decides*, which is the part that would otherwise be a plan conditional in
 * a component — the thing CLAUDE.md forbids outright:
 *
 * - an action the caller marked `hide` is **absent**, not disabled;
 * - an action marked `upgrade` is present, marked, and still fires `onAction`,
 *   so the caller can show the upgrade path it knows about;
 * - the Create Event submenu disappears when neither kind is available, rather
 *   than opening onto an empty list;
 * - every action carries an accessible name, which is P29's acceptance
 *   criterion ("every card action has an aria-label");
 * - the title is a link when the caller gives an `href`, and a button when it
 *   does not — a card in a picker that navigates nowhere must not be a link
 *   to `#`.
 */

const product: FeedProduct = {
  id: 'p1',
  name: 'Cedar hand plane',
  business: 'Bramble & Oak',
  priceMinor: 12_500,
  currency: 'GBP',
  aspect: 1.25,
};

function renderCard(props: Partial<ComponentProps<typeof ProductCard>> = {}) {
  return render(<ProductCard product={product} revealed tilt={false} {...props} />);
}

/**
 * Stand-in for `next/link`.
 *
 * `apps/web` passes the real one so the feed soft-navigates; the package may
 * not depend on a framework, so the component arrives as a prop.
 */
function FrameworkLink({ href, children, ...rest }: ComponentProps<'a'>) {
  return (
    <a data-testid="framework-link" href={href} {...rest}>
      {children}
    </a>
  );
}

/**
 * Open the meatball menu and wait for its items.
 *
 * `userEvent.setup()` per interaction rather than the bare default export: the
 * default is the legacy direct API, and `setup()` is what installs the pointer
 * and keyboard state Radix's menu reads. The whole repository uses `setup()`
 * for the same reason — see `test/form.test.tsx`.
 */
async function openMenu(): Promise<void> {
  await userEvent.setup().click(screen.getByRole('button', { name: /more actions for/iu }));
}

describe('the overlay icons', () => {
  it('names Share and Visit Site after the thing they act on', () => {
    renderCard();

    // Not "Share" — twenty cards would give twenty identical names, and a
    // screen-reader user listing the buttons would see no difference between
    // them (WCAG 2.4.6).
    expect(screen.getByRole('button', { name: 'Share Cedar hand plane' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: "Visit Bramble & Oak's site" })).toBeInTheDocument();
  });

  it('removes one the caller hid', () => {
    renderCard({ available: { visit: 'hide' } });

    expect(screen.getByRole('button', { name: /^Share/u })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Visit/u })).not.toBeInTheDocument();
  });
});

/**
 * Open the Create Event submenu the keyboard way (q1290): focus its trigger and
 * press ArrowRight — the path a keyboard user takes, and the one jsdom drives
 * reliably (Radix opens a submenu on pointer *movement*, which jsdom has none of).
 */
async function openEventSubmenu(): Promise<void> {
  const trigger = screen.getByRole('menuitem', { name: /^create event$/iu });
  trigger.focus();
  await userEvent.setup().keyboard('{ArrowRight}');
  await screen.findAllByRole('menuitem', { name: /^(create meetup event|set up a date)/iu });
}

describe('the meatball menu', () => {
  it('offers all of HOME-3 when nothing is gated', async () => {
    renderCard();
    await openMenu();

    // Like and Wishlist are checkbox items — they reflect server state — while
    // the rest are plain items. Asserted by their real roles rather than by a
    // generic text query, because the role is the part that tells a screen
    // reader "this one is a toggle".
    for (const name of [/^Like$/u, /^Wishlist$/u]) {
      expect(screen.getByRole('menuitemcheckbox', { name })).toBeInTheDocument();
    }
    for (const name of [/^Rate$/u, /^Gift this$/u, /^Create Event$/u]) {
      expect(screen.getByRole('menuitem', { name })).toBeInTheDocument();
    }
    // q1290: the two events are children of Create Event, not top-level entries.
    expect(screen.queryByRole('menuitem', { name: /^set up a date$/iu })).not.toBeInTheDocument();

    await openEventSubmenu();
    for (const name of [/^Create Meetup Event$/u, /^Set Up a Date$/u]) {
      expect(screen.getByRole('menuitem', { name })).toBeInTheDocument();
    }
  });

  it('opens Create Event with ArrowRight and closes it with Escape (q1290)', async () => {
    renderCard();
    await openMenu();

    const trigger = screen.getByRole('menuitem', { name: /^create event$/iu });
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    await openEventSubmenu();
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    await userEvent.setup().keyboard('{Escape}');
    expect(
      screen.queryByRole('menuitem', { name: /^create meetup event$/iu }),
    ).not.toBeInTheDocument();
  });

  it('omits Gift this entirely when the caller resolved it to hide', async () => {
    // `gift_this` off, or `can('gift.send')` denied on a flag. Either way the
    // entry is absent rather than disabled — a disabled control with no
    // explanation advertises an unreleased feature.
    renderCard({ available: { gift: 'hide' } });
    await openMenu();

    expect(screen.queryByRole('menuitem', { name: /gift this/iu })).not.toBeInTheDocument();
  });

  // TASK-193 (PRD §12 q1302): a shop that cannot be paid out.
  it('draws Gift this disabled with its reason, focusable, and fires nothing', async () => {
    const onAction = vi.fn();
    renderCard({ giftUnavailable: 'This shop isn’t set up for gifts yet', onAction });
    await openMenu();

    const entry = screen.getByRole('menuitem', { name: /gift this/iu });
    expect(entry).toHaveAttribute('aria-disabled', 'true');
    expect(entry).toHaveAccessibleName(/This shop isn’t set up for gifts yet/u);
    expect(entry).not.toHaveAttribute('data-disabled');

    await userEvent.setup().click(entry);
    expect(onAction).not.toHaveBeenCalled();
  });

  it('still omits Gift this when hidden, whatever the reason given', async () => {
    renderCard({
      available: { gift: 'hide' },
      giftUnavailable: 'This shop isn’t set up for gifts yet',
    });
    await openMenu();

    expect(screen.queryByRole('menuitem', { name: /gift this/iu })).not.toBeInTheDocument();
  });

  it('keeps an upgrade entry selectable and marks it', async () => {
    const onAction = vi.fn();
    renderCard({ available: { gift: 'upgrade' }, upgradeLabel: 'Upgrade', onAction });
    await openMenu();

    const entry = screen.getByRole('menuitem', { name: /gift this/iu });
    expect(entry).toHaveTextContent('Upgrade');

    await userEvent.setup().click(entry);
    expect(onAction).toHaveBeenCalledWith('gift', product);
  });

  it('draws no mark when the caller passes a null label, and still fires (TASK-144)', async () => {
    // Signed out, the feed's `upgrade` entries go to sign-in when pressed, so
    // a "Sign in" suffix on each only cluttered the menu (owner, 2026-10-22).
    const onAction = vi.fn();
    renderCard({ available: { like: 'upgrade' }, upgradeLabel: null, onAction });
    await openMenu();

    const entry = screen.getByRole('menuitemcheckbox', { name: 'Like' });
    expect(entry).toHaveTextContent(/^Like$/u);

    await userEvent.setup().click(entry);
    expect(onAction).toHaveBeenCalledWith('like', product);
  });

  it('drops both event entries when neither kind is available', async () => {
    renderCard({
      available: { 'create-meetup-event': 'hide', 'create-date-event': 'hide' },
    });
    await openMenu();

    expect(screen.queryByRole('menuitem', { name: /create meetup/iu })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /set up a date/iu })).not.toBeInTheDocument();
    // q1290: Create Event shows only when a child does — never a submenu onto nothing.
    expect(screen.queryByRole('menuitem', { name: /create event/iu })).not.toBeInTheDocument();
  });

  it('draws no trigger when every entry is hidden, so it never opens an empty menu (TASK-117n)', () => {
    renderCard({
      available: {
        like: 'hide',
        wishlist: 'hide',
        rate: 'hide',
        gift: 'hide',
        'create-meetup-event': 'hide',
        'create-date-event': 'hide',
      },
    });

    expect(screen.queryByRole('button', { name: /more actions for/iu })).not.toBeInTheDocument();
    // Share and Visit Site are not menu entries and stay.
    expect(screen.getByRole('button', { name: `Share ${product.name}` })).toBeInTheDocument();
  });

  it('keeps the trigger while one entry is left', async () => {
    renderCard({
      available: {
        like: 'hide',
        wishlist: 'hide',
        gift: 'hide',
        'create-meetup-event': 'hide',
        'create-date-event': 'hide',
      },
    });
    await openMenu();

    expect(await screen.findByRole('menuitem', { name: /^rate/iu })).toBeInTheDocument();
  });

  it('gates each child on its own decision (q1250, kept by q1290)', async () => {
    renderCard({ available: { 'create-date-event': 'hide' } });
    await openMenu();
    await openEventSubmenu();

    expect(screen.getByRole('menuitem', { name: /^create meetup event$/iu })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /set up a date/iu })).not.toBeInTheDocument();
  });

  it('marks the child its plan does not cover, not Create Event itself', async () => {
    renderCard({ available: { 'create-meetup-event': 'upgrade' }, upgradeLabel: 'Upgrade' });
    await openMenu();

    expect(screen.getByRole('menuitem', { name: /^create event$/iu })).not.toHaveTextContent(
      'Upgrade',
    );
    await openEventSubmenu();
    expect(screen.getByRole('menuitem', { name: /^create meetup event/iu })).toHaveTextContent(
      'Upgrade',
    );
    expect(screen.getByRole('menuitem', { name: /^set up a date/iu })).not.toHaveTextContent(
      'Upgrade',
    );
  });

  // TASK-200 (PRD §12 q1254): everyone sees Create Event; a refused child is
  // drawn with its reason, like an unpayable Gift this.
  it('draws a refused child disabled with its reason, focusable, and fires nothing', async () => {
    const onAction = vi.fn();
    renderCard({
      available: { 'create-date-event': 'hide' },
      createEventUnavailable: { 'create-date-event': 'Turn on Date Mode to set up a date' },
      onAction,
    });
    await openMenu();
    await openEventSubmenu();

    const date = screen.getByRole('menuitem', { name: /^set up a date/iu });
    expect(date).toHaveAttribute('aria-disabled', 'true');
    expect(date).toHaveAccessibleName(/Turn on Date Mode to set up a date/u);
    expect(date).not.toHaveAttribute('data-disabled');
    expect(screen.getByRole('menuitem', { name: /^create meetup event$/iu })).not.toHaveAttribute(
      'aria-disabled',
    );

    await userEvent.setup().click(date);
    expect(onAction).not.toHaveBeenCalled();
  });

  it('keeps Create Event when both children are refused, each with its reason', async () => {
    renderCard({
      available: { 'create-meetup-event': 'hide', 'create-date-event': 'hide' },
      createEventUnavailable: {
        'create-meetup-event': 'Not available yet',
        'create-date-event': 'Not available yet',
      },
    });
    await openMenu();
    await openEventSubmenu();

    for (const name of [/^create meetup event/iu, /^set up a date/iu]) {
      expect(screen.getByRole('menuitem', { name })).toHaveAttribute('aria-disabled', 'true');
    }
  });

  it('fires each child with its own action', async () => {
    const onAction = vi.fn();
    renderCard({ onAction });
    await openMenu();
    await openEventSubmenu();

    await userEvent.setup().click(screen.getByRole('menuitem', { name: /^set up a date$/iu }));
    expect(onAction).toHaveBeenCalledWith('create-date-event', product);

    await openMenu();
    await openEventSubmenu();
    await userEvent
      .setup()
      .click(screen.getByRole('menuitem', { name: /^create meetup event$/iu }));
    expect(onAction).toHaveBeenCalledWith('create-meetup-event', product);
  });
});

describe('the title', () => {
  it('is a button when there is nowhere to go', () => {
    const onAction = vi.fn();
    renderCard({ onAction });

    const title = screen.getByRole('button', { name: product.name });
    expect(title).toHaveAttribute('type', 'button');
  });

  it('is a link when the caller gives an href, and still reports the action', async () => {
    const onAction = vi.fn();
    renderCard({ href: '/biz/bramble-oak/products#cedar-hand-plane', onAction });

    const title = screen.getByRole('link', { name: product.name });
    expect(title).toHaveAttribute('href', '/biz/bramble-oak/products#cedar-hand-plane');

    await userEvent.setup().click(title);
    expect(onAction).toHaveBeenCalledWith('open', product);
  });

  it('takes the card’s colour, not the link colour, over the photograph (TASK-117n)', () => {
    renderCard({ href: '/somewhere' });

    // The base layer paints every `a` ember; over a photo that is unreadable.
    expect(screen.getByRole('link', { name: product.name })).toHaveClass(
      'text-inherit',
      'hover:text-inherit',
    );
  });

  it('renders through a caller-supplied link component', () => {
    renderCard({ href: '/somewhere', linkComponent: FrameworkLink });

    expect(screen.getByTestId('framework-link')).toHaveAccessibleName(product.name);
  });
});

describe('ProductCard — an enterprise unit (q987, q996)', () => {
  it('draws the creative and its partner under the product, and a call link to the tracking number', () => {
    render(
      <ProductCard
        product={{
          ...product,
          sponsored: true,
          promotion: {
            headline: 'Fresh at Leeds',
            body: null,
            coBrandLabel: 'With Corner Café',
            coBrandLogoUrl: 'https://cdn.test/logo-thumb.webp',
          },
          callHref: 'tel:+442071230000',
        }}
        revealed
        tilt={false}
      />,
    );
    expect(screen.getByText('Fresh at Leeds')).toBeInTheDocument();
    expect(screen.getByText('With Corner Café')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="product-co-brand-logo"]')).toHaveAttribute(
      'src',
      'https://cdn.test/logo-thumb.webp',
    );
    expect(screen.getByRole('link', { name: 'Call Bramble & Oak' })).toHaveAttribute(
      'href',
      'tel:+442071230000',
    );
  });

  it('draws neither for a product with no creative or number', () => {
    renderCard();
    expect(screen.queryByRole('link', { name: /^Call / })).toBeNull();
    expect(document.querySelector('[data-slot="product-promotion"]')).toBeNull();
  });
});

/*
 * TASK-251 (PRD §12 q1479): a venue card adds Host a Party and, at a sports
 * venue, Get a Friendly Game Going to Create Event — on the venue kind alone,
 * with the gate, mark and refusal of Create Meetup Event.
 */
describe('the venue entries (TASK-251)', () => {
  const party = /^Host a Party/u;
  const game = /^Get a Friendly Game Going/u;

  it('offers nothing new on a card that is not a venue', async () => {
    renderCard({ onOccasion: vi.fn() });
    await openMenu();
    await openEventSubmenu();
    expect(screen.queryByRole('menuitem', { name: party })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: game })).not.toBeInTheDocument();
  });

  it('offers a party at a hospitality venue and both at a sports venue', async () => {
    const onOccasion = vi.fn();
    const { unmount } = renderCard({
      product: { ...product, venueKind: 'hospitality' },
      onOccasion,
    });
    await openMenu();
    await openEventSubmenu();
    expect(screen.getByRole('menuitem', { name: party })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: game })).not.toBeInTheDocument();
    unmount();

    renderCard({ product: { ...product, venueKind: 'sport' }, onOccasion });
    await openMenu();
    await openEventSubmenu();
    await userEvent.setup().click(screen.getByRole('menuitem', { name: game }));
    expect(onOccasion).toHaveBeenCalledWith('game', expect.objectContaining({ id: 'p1' }));
  });

  it('follows Create Meetup Event: hidden with it, inert with its reason', async () => {
    const onOccasion = vi.fn();
    const { unmount } = renderCard({
      product: { ...product, venueKind: 'sport' },
      onOccasion,
      available: { 'create-meetup-event': 'hide' },
    });
    await openMenu();
    await openEventSubmenu();
    expect(screen.queryByRole('menuitem', { name: party })).not.toBeInTheDocument();
    unmount();

    renderCard({
      product: { ...product, venueKind: 'sport' },
      onOccasion,
      createEventUnavailable: { 'create-meetup-event': 'Not open here yet' },
    });
    await openMenu();
    await openEventSubmenu();
    const item = screen.getByRole('menuitem', { name: party });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    await userEvent.setup().click(item);
    expect(onOccasion).not.toHaveBeenCalled();
  });
});
