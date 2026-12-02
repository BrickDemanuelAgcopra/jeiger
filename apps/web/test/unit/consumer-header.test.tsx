/**
 * The consumer shell's header (TASK-117c · feature map §0, §5): the design's
 * `AppHeader` with the sections, search, Date Mode, the inboxes, the theme
 * toggle and the account menu — signed in and signed out, in both languages.
 *
 * The two async Server Components it nests (`BrandHomeLink`, `SiteHeaderNav`)
 * are stood in for — each has its own test — so this one is about the header's
 * own decisions. `SiteHeaderNav` here draws the built-in nav, as it does until
 * an editor publishes a `web` menu.
 */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatingModeResponse } from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

const state = vi.hoisted(() => ({
  locale: 'en' as 'en' | 'es',
  pathname: '/',
  datingMode: undefined as DatingModeResponse | undefined,
}));

vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({
      locale: state.locale,
      messages: state.locale === 'en' ? en : es,
      namespace: namespace as never,
    }),
}));
vi.mock('next/navigation', () => ({ usePathname: () => state.pathname }));
// TASK-176: the greeting cards entry follows `greeting_cards`.
const flagState: { flags: Record<string, boolean> } = { flags: {} };
vi.mock('@/lib/server/cached', () => ({ cachedPublicFlags: async () => flagState.flags }));
const setDatingModeAction = vi.hoisted(() => vi.fn());
vi.mock('@/actions/mode.actions', () => ({
  readDatingMode: async () => state.datingMode,
  setDatingModeAction,
}));
vi.mock('@/actions/auth.actions', () => ({ logoutAction: vi.fn() }));
vi.mock('@/components/brand/brand-home-link', () => ({
  BrandHomeLink: () => <a href="/">JEIGER home</a>,
}));
// TASK-249: the header's sections are the product catalogue.
const CATEGORY_TREE = [
  {
    id: 'c0000000-0000-4000-8000-000000000001',
    slug: 'events-venues',
    name: 'Venues & Spaces',
    children: [
      {
        id: 'c0000000-0000-4000-8000-000000000011',
        slug: 'function-rooms',
        name: 'Function rooms',
      },
    ],
  },
  {
    id: 'c0000000-0000-4000-8000-000000000002',
    slug: 'sports-recreation',
    name: 'Sports & Courts',
    children: [],
  },
  {
    id: 'c0000000-0000-4000-8000-000000000003',
    slug: 'food-drink',
    name: 'Food & Drink',
    children: [],
  },
];
vi.mock('@/lib/server/taxonomy', () => ({ productCategories: async () => CATEGORY_TREE }));
vi.mock('@/components/cms/site-chrome', () => ({
  SiteHeaderNav: ({ builtIn }: { builtIn: React.ReactNode }) => builtIn,
}));

// Radix's switch measures itself; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
};

const { ConsumerHeader } = await import('@/components/shell/consumer-header');
const { isCurrentSection } = await import('@/components/shell/header-nav-link');

const OFF_EFFECTS = {
  hiddenFromCandidates: true,
  pauseMatchTimers: true,
  chatsReadable: true,
  chatsWritable: false,
};

const DATE_MODE_OFF: DatingModeResponse = {
  enabled: false,
  canEnable: true,
  blockedReason: null,
  changedAt: null,
  offEffects: OFF_EFFECTS,
};

/** jsdom has no `matchMedia`; the OS preference is dark unless a test says otherwise. */
function stubMatchMedia(prefersLight: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: prefersLight && query === '(prefers-color-scheme: light)',
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

async function draw(signedIn: boolean): Promise<HTMLElement> {
  render(
    <NextIntlClientProvider locale={state.locale} messages={state.locale === 'en' ? en : es}>
      {await ConsumerHeader({ signedIn, csrf: 'csrf-token' })}
    </NextIntlClientProvider>,
  );
  return screen.getByRole('banner');
}

/** jsdom cannot follow a link; the menu's own click listener still sees the click. */
function stayOnPage(event: MouseEvent): void {
  event.preventDefault();
}

beforeEach(() => {
  document.addEventListener('click', stayOnPage);
  setDatingModeAction.mockReset();
  state.locale = 'en';
  state.pathname = '/';
  state.datingMode = undefined;
  stubMatchMedia(false);
  document.documentElement.removeAttribute('data-theme');
  localStorage.clear();
});

afterEach(() => {
  document.removeEventListener('click', stayOnPage);
  vi.unstubAllGlobals();
});

describe('ConsumerHeader, signed out', () => {
  it('draws the catalogue sections, the search form and Sign in — nothing that needs an account', async () => {
    const header = await draw(false);
    const nav = within(header).getByRole('navigation', { name: 'Primary' });
    expect(
      within(nav)
        .getAllByRole('link')
        // The section menus' own links sit inside their `<details>` panels.
        .filter((link) => link.closest('details') === null)
        .map((link) => link.textContent),
    ).toEqual(['Home', 'Venues & Spaces', 'Sports & Courts', 'Food & Drink']);
    expect(
      within(nav)
        .getAllByRole('link', { name: 'Venues & Spaces' })
        .find((link) => link.closest('details') === null),
    ).toHaveAttribute('href', '/?category=events-venues');

    const field = within(header).getByRole('searchbox', { name: 'Search' });
    expect(field).toHaveAttribute('name', 'q');
    expect(field.closest('form')).toHaveAttribute('action', '/search');
    expect(field.closest('form')).toHaveAttribute('method', 'get');

    expect(within(header).getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
    expect(within(header).queryByRole('link', { name: 'Notifications' })).toBeNull();
    expect(within(header).queryByRole('link', { name: 'Messages' })).toBeNull();
    expect(within(header).queryByTestId('account-menu')).toBeNull();
    expect(within(header).queryByRole('switch')).toBeNull();
  });

  it('keeps search reachable where the field is hidden, as an icon link', async () => {
    const header = await draw(false);
    expect(within(header).getByRole('link', { name: 'Search' })).toHaveAttribute('href', '/search');
  });

  it('puts List your business beside Sign in (TASK-252b)', async () => {
    const header = await draw(false);
    const list = within(header).getByRole('link', { name: 'List your business' });
    expect(list).toHaveAttribute('href', '/for-business');
    // Beside Sign in: the next link in the header's own order.
    const links = within(header).getAllByRole('link');
    expect(links[links.indexOf(list) + 1]).toBe(
      within(header).getByRole('link', { name: 'Sign in' }),
    );
    // The orange (primary) action is this one; Sign in is the neutral glass (owner, 2026-12-02).
    expect(list.className).toContain('bg-glass-brand');
    expect(within(header).getByRole('link', { name: 'Sign in' }).className).not.toContain(
      'bg-glass-brand',
    );
  });

  it('draws no skip link of its own — the root layout already has one', async () => {
    const header = await draw(false);
    expect(within(header).queryByRole('link', { name: /skip/iu })).toBeNull();
  });
});

describe('ConsumerHeader, signed in', () => {
  it('adds the account-only sections, the two inboxes and the account menu', async () => {
    state.datingMode = DATE_MODE_OFF;
    const header = await draw(true);
    const nav = within(header).getByRole('navigation', { name: 'Primary' });
    expect(
      within(nav)
        .getAllByRole('link')
        // The section menus' own links sit inside their `<details>` panels.
        .filter((link) => link.closest('details') === null)
        .map((link) => link.textContent),
    ).toEqual(['Home', 'Venues & Spaces', 'Sports & Courts', 'Food & Drink']);
    // TASK-249: the community sections live in the footer now.
    for (const moved of ['Groups', 'Events', 'Talk', 'Dating']) {
      expect(within(nav).queryByRole('link', { name: moved })).toBeNull();
    }

    expect(within(header).getByRole('link', { name: 'Notifications' })).toHaveAttribute(
      'href',
      '/notifications',
    );
    expect(within(header).getByRole('link', { name: 'Messages' })).toHaveAttribute(
      'href',
      '/messages',
    );

    const menu = within(header).getByTestId('account-menu');
    expect(menu.querySelector('summary')).toHaveAttribute('aria-label', 'Account menu');
    expect(
      within(menu)
        .getAllByRole('link', { hidden: true })
        .map((link) => [link.textContent, link.getAttribute('href')]),
    ).toEqual([
      ['Profile', '/profile'],
      ['Friends', '/friends'],
      ['Collections', '/collections'],
      ['Games', '/games'],
      ['Practice RPS', '/games/practice'],
      ['Settings', '/settings'],
    ]);
    expect(within(menu).getByRole('button', { name: 'Sign out', hidden: true })).toHaveAttribute(
      'type',
      'submit',
    );
    expect(within(header).queryByRole('link', { name: 'Sign in' })).toBeNull();
    // TASK-252b: a signed-in merchant reaches it beside the account menu too.
    expect(within(header).getByRole('link', { name: 'List your business' })).toHaveAttribute(
      'href',
      '/for-business',
    );
  });

  it('offers greeting cards in the account menu only while greeting_cards is on (TASK-176)', async () => {
    state.datingMode = DATE_MODE_OFF;
    flagState.flags = { greeting_cards: true };
    const header = await draw(true);
    const menu = within(header).getByTestId('account-menu');
    expect(
      within(menu).getByRole('link', { name: 'Greeting cards', hidden: true }),
    ).toHaveAttribute('href', '/cards');
    flagState.flags = {};
  });

  it('offers tournaments in the account menu only while tournaments is on (TASK-244e)', async () => {
    state.datingMode = DATE_MODE_OFF;
    flagState.flags = {};
    const closed = within(await draw(true)).getByTestId('account-menu');
    expect(within(closed).queryByRole('link', { name: 'Tournaments', hidden: true })).toBeNull();
    cleanup();
    flagState.flags = { tournaments: true };
    const menu = within(await draw(true)).getByTestId('account-menu');
    expect(within(menu).getByRole('link', { name: 'Tournaments', hidden: true })).toHaveAttribute(
      'href',
      '/tournaments',
    );
    flagState.flags = {};
  });

  it('draws no Date Mode switch and no Set up Date Mode link (TASK-250, q1477)', async () => {
    for (const datingMode of [
      DATE_MODE_OFF,
      { ...DATE_MODE_OFF, canEnable: false, blockedReason: 'phone_unverified' as const },
    ]) {
      state.datingMode = datingMode;
      // oxlint-disable-next-line no-await-in-loop -- one render at a time, cleaned up below
      const header = await draw(true);
      expect(within(header).queryByRole('switch')).toBeNull();
      expect(within(header).queryByRole('link', { name: 'Set up Date Mode' })).toBeNull();
      expect(within(header).queryByRole('link', { name: /Create event/iu })).toBeNull();
      cleanup();
    }
  });

  it('closes the account menu when one of its links is followed, and on Escape', async () => {
    state.datingMode = DATE_MODE_OFF;
    const header = await draw(true);
    const menu = within(header).getByTestId('account-menu') as HTMLDetailsElement;

    menu.open = true;
    fireEvent.click(within(menu).getByRole('link', { name: 'Friends' }));
    expect(menu.open).toBe(false);

    menu.open = true;
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(menu.open).toBe(false);

    menu.open = true;
    fireEvent.pointerDown(document.body);
    expect(menu.open).toBe(false);
  });
});

describe('the current section', () => {
  it('marks Home on the home page, and only there', async () => {
    state.pathname = '/';
    const home = await draw(false);
    expect(within(home).getByRole('link', { name: 'Home' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    cleanup();
    state.pathname = '/groups/7d1c0b5e';
    const elsewhere = await draw(false);
    expect(within(elsewhere).getByRole('link', { name: 'Home' })).not.toHaveAttribute(
      'aria-current',
    );
  });

  it('opens a featured root on its kinds, "All …" first (TASK-249)', async () => {
    const header = await draw(false);
    const menu = within(header).getByTestId('category-menu-events-venues');
    expect(
      within(menu)
        .getAllByRole('link', { hidden: true })
        .map((link) => [link.textContent, link.getAttribute('href')]),
    ).toEqual([
      ['All Venues & Spaces', '/?category=events-venues'],
      ['Function rooms', '/?category=events-venues&sub=function-rooms'],
    ]);
  });

  it('treats Home as current on itself only, and a section on itself and below', () => {
    expect(isCurrentSection('/', '/')).toBe(true);
    expect(isCurrentSection('/', '/groups')).toBe(false);
    expect(isCurrentSection('/groups', '/groups')).toBe(true);
    expect(isCurrentSection('/groups', '/groups/abc/events')).toBe(true);
    expect(isCurrentSection('/groups', '/groupsx')).toBe(false);
  });
});

describe('the theme toggle', () => {
  it('reads the dark default, then writes the choice where the theme script reads it', async () => {
    const header = await draw(false);
    const toggle = within(header).getByRole('button', { name: 'Switch to light theme' });

    fireEvent.click(toggle);
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    expect(localStorage.getItem('jg-theme')).toBe('light');
    expect(
      await within(header).findByRole('button', { name: 'Switch to dark theme' }),
    ).toBeInTheDocument();
  });

  it('stays dark under an OS light preference when nothing was chosen (TASK-117s)', async () => {
    stubMatchMedia(true);
    const header = await draw(false);
    expect(
      within(header).getByRole('button', { name: 'Switch to light theme' }),
    ).toBeInTheDocument();
  });

  it('reads a chosen light theme', async () => {
    document.documentElement.setAttribute('data-theme', 'light');
    const header = await draw(false);
    expect(
      within(header).getByRole('button', { name: 'Switch to dark theme' }),
    ).toBeInTheDocument();
  });
});

describe('in Spanish', () => {
  it('words every control from the catalogue', async () => {
    state.locale = 'es';
    state.datingMode = DATE_MODE_OFF;
    const header = await draw(true);
    expect(within(header).getByRole('link', { name: 'Inicio' })).toBeInTheDocument();
    expect(within(header).getByRole('searchbox', { name: 'Buscar' })).toHaveAttribute(
      'placeholder',
      'Busca productos, lugares, grupos, personas…',
    );
    // TASK-250 (q1477): no Date Mode switch in the header.
    expect(within(header).queryByRole('switch')).toBeNull();
    expect(within(header).getByRole('link', { name: 'Notificaciones' })).toBeInTheDocument();
    expect(
      within(header).getByRole('button', { name: 'Cambiar al tema claro' }),
    ).toBeInTheDocument();
    expect(within(header).getByTestId('account-menu').querySelector('summary')).toHaveAttribute(
      'aria-label',
      'Menú de la cuenta',
    );
    expect(within(header).getByRole('link', { name: 'Publica tu negocio' })).toHaveAttribute(
      'href',
      '/for-business',
    );
  });
});
