/**
 * The menu manager's vocabulary (P98b · `RST-3`).
 *
 * Every reader is held to the contracts write schema it feeds (P85f), and the
 * draft reader is held to the **editor that renders the names it reads** —
 * rendered, submitted through `new FormData(form)`, and compared with the
 * draft it started from, before and after a row is removed and one added.
 * Prices are swept both ways in a two-, a zero- and a three-decimal currency.
 */

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import {
  MenuCreateSchema,
  MenuDraftSchema,
  MenuItemWriteSchema,
  OrderingLinkWriteSchema,
  PERMISSIONS,
  permissionsForGrants,
  type MenuDraft,
  type OrderingLinkList,
} from '@jeiger/contracts';

vi.mock('@/actions/menu.actions', () => {
  const idle = vi.fn(async () => undefined);
  return {
    applyMenuImport: idle,
    archiveItem: idle,
    archiveMenu: idle,
    archiveSection: idle,
    createItem: idle,
    createMenu: idle,
    createSection: idle,
    discardMenuImport: idle,
    linkOrdering: idle,
    saveItem: idle,
    saveMenu: idle,
    saveSection: idle,
    startMenuImport: idle,
    unlinkOrdering: idle,
  };
});

import messages from '../../messages/en.json';
import { DraftEditor } from '@/components/menus/menu-forms';
import {
  MENU_TABS,
  draftErrorPlace,
  isDormant,
  linkableProviders,
  menuPath,
  parseDraftForm,
  parseImportForm,
  parseItemForm,
  parseMenuCreateForm,
  parseMenuUpdateForm,
  parseOrderingLinkForm,
  parseSectionForm,
  priceInputOf,
  readPrice,
} from '@/lib/menus';
import { NAV_NODES } from '@/lib/nav';

const BUSINESS = '44444444-2222-4333-8444-555555555555';
const PHOTO = '11111111-2222-4333-8444-555555555555';
const OTHER_PHOTO = '11111111-2222-4333-8444-666666666666';
const IMPORT = '22222222-2222-4333-8444-555555555555';

function formOf(entries: readonly (readonly [string, string])[]): FormData {
  const form = new FormData();
  for (const [name, value] of entries) form.append(name, value);
  return form;
}

describe('the section and its tabs', () => {
  const root = resolve(import.meta.dirname, '../../src/app/(dashboard)/b/[businessId]/menus');

  it('serves every tab, and nothing a tab does not name at the top level', () => {
    for (const tab of MENU_TABS) {
      const file = resolve(root, tab.segment, 'page.tsx');
      expect(existsSync(file), tab.segment).toBe(true);
    }
    expect(menuPath(BUSINESS, 'vision')).toBe(`/b/${BUSINESS}/menus/vision`);
    expect(menuPath(BUSINESS)).toBe(`/b/${BUSINESS}/menus`);
  });

  it('is one node on the permission every P98a route asks, drawn to the roles that hold it', () => {
    const node = NAV_NODES.find((entry) => entry.segment === 'menus');
    expect(node).toMatchObject({ permission: 'permission.menu.manage', built: true });
    expect(PERMISSIONS.some((entry) => entry.key === 'permission.menu.manage')).toBe(true);
    const holds = (role: string): boolean =>
      permissionsForGrants([{ role, scopeId: BUSINESS }]).includes('permission.menu.manage');
    expect(holds('business.owner')).toBe(true);
    expect(holds('business.manager')).toBe(true);
    expect(holds('business.restaurant_host')).toBe(true);
    expect(holds('business.billing_only')).toBe(false);
    expect(holds('business.marketing')).toBe(false);
  });
});

describe('a price box', () => {
  it('round-trips every amount in the menu’s own exponent', () => {
    for (const [currency, samples] of [
      ['USD', [0, 1, 5, 99, 100, 750, 1_250, 99_999, 100_000_000]],
      ['JPY', [0, 1, 1_200, 99_999, 100_000_000]],
      ['BHD', [0, 1, 10, 1_234, 12_500]],
    ] as const) {
      for (const minor of samples) {
        const shown = priceInputOf(minor, currency);
        expect(readPrice(shown, currency), `${currency} ${shown}`).toEqual({ ok: true, minor });
      }
    }
    expect(priceInputOf(750, 'USD')).toBe('7.50');
    expect(priceInputOf(5, 'USD')).toBe('0.05');
    expect(priceInputOf(1_200, 'JPY')).toBe('1200');
    expect(priceInputOf(1_234, 'BHD')).toBe('1.234');
    expect(priceInputOf(null, 'USD')).toBe('');
  });

  it('reads empty as no price, and refuses what it cannot read rather than guessing', () => {
    expect(readPrice('', 'USD')).toEqual({ ok: true, minor: null });
    expect(readPrice('   ', 'USD')).toEqual({ ok: true, minor: null });
    expect(readPrice('12.5', 'USD')).toEqual({ ok: true, minor: 1_250 });
    expect(readPrice('$12', 'USD')).toEqual({ ok: true, minor: 1_200 });
    for (const typed of ['market price', '12/18', '1,250.00', '12.505', '-3']) {
      expect(readPrice(typed, 'USD'), typed).toEqual({ ok: false });
    }
    // A yen menu has no decimals: "12.50" is not a yen price.
    expect(readPrice('12.50', 'JPY')).toEqual({ ok: false });
  });
});

describe('the readers write what the API parses', () => {
  it('reads a new menu: the currency upper-cased, blanks as null or the default', () => {
    const parsed = parseMenuCreateForm(
      formOf([
        ['name', ' Dinner '],
        ['description', ''],
        ['currency', 'usd'],
        ['position', ''],
      ]),
    );
    expect(parsed).toEqual({
      ok: true,
      data: { name: 'Dinner', description: null, currency: 'USD', position: 0 },
    });
    if (parsed.ok) expect(MenuCreateSchema.parse(parsed.data)).toEqual(parsed.data);
    const bad = parseMenuCreateForm(
      formOf([
        ['name', 'x'],
        ['currency', 'dollars'],
      ]),
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.failure.fieldErrors.map((error) => error.path)).toContain('currency');
  });

  it('reads a menu edit and a section without a currency', () => {
    expect(
      parseMenuUpdateForm(
        formOf([
          ['name', 'Lunch'],
          ['description', 'Noon to 3'],
          ['position', '2'],
        ]),
      ),
    ).toEqual({ ok: true, data: { name: 'Lunch', description: 'Noon to 3', position: 2 } });
    expect(parseSectionForm(formOf([['name', 'Mains']]))).toEqual({
      ok: true,
      data: { name: 'Mains', description: null, position: 0 },
    });
    expect(parseSectionForm(formOf([['name', '']])).ok).toBe(false);
  });

  it('reads a dish: unticked boxes false, every tick kept in order, the price in the menu’s currency', () => {
    const parsed = parseItemForm(
      formOf([
        ['name', 'Risotto'],
        ['description', ''],
        ['price', '18'],
        ['dietary', 'vegetarian'],
        ['dietary', 'gluten_free'],
        ['photoIds', OTHER_PHOTO],
        ['photoIds', PHOTO],
        ['position', '3'],
      ]),
      'USD',
    );
    expect(parsed).toEqual({
      ok: true,
      data: {
        name: 'Risotto',
        description: null,
        priceMinor: 1_800,
        dietary: ['vegetarian', 'gluten_free'],
        popular: false,
        photoIds: [OTHER_PHOTO, PHOTO],
        available: false,
        position: 3,
      },
    });
    if (parsed.ok) expect(MenuItemWriteSchema.parse(parsed.data)).toEqual(parsed.data);

    const ticked = parseItemForm(
      formOf([
        ['name', 'Soup'],
        ['price', ''],
        ['popular', 'on'],
        ['available', 'on'],
      ]),
      'JPY',
    );
    expect(ticked).toMatchObject({
      ok: true,
      data: { priceMinor: null, popular: true, available: true, dietary: [], photoIds: [] },
    });
  });

  it('refuses an unreadable price on the Price box, and never sends it as no price', () => {
    const parsed = parseItemForm(
      formOf([
        ['name', 'Oysters'],
        ['price', 'market'],
      ]),
      'USD',
    );
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.failure.fieldErrors).toEqual([expect.objectContaining({ path: 'priceMinor' })]);
    }
  });

  it('reads a Menu Vision request, and names the photograph when none was chosen', () => {
    expect(
      parseImportForm(
        formOf([
          ['mediaId', PHOTO],
          ['currency', 'eur'],
        ]),
      ),
    ).toEqual({
      ok: true,
      data: { mediaId: PHOTO, currency: 'EUR' },
    });
    const none = parseImportForm(
      formOf([
        ['mediaId', ''],
        ['currency', 'EUR'],
      ]),
    );
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.failure.fieldErrors[0]?.path).toBe('mediaId');
  });

  it('reads an ordering link', () => {
    const parsed = parseOrderingLinkForm(
      formOf([
        ['provider', 'direct'],
        ['mode', 'takeout'],
        ['externalRef', 'https://order.example.com'],
      ]),
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(OrderingLinkWriteSchema.parse(parsed.data)).toEqual(parsed.data);
    expect(
      parseOrderingLinkForm(
        formOf([
          ['provider', 'direct'],
          ['mode', 'drone'],
        ]),
      ).ok,
    ).toBe(false);
  });
});

describe('ordering choices', () => {
  const list: OrderingLinkList = {
    links: [
      {
        id: PHOTO,
        businessId: BUSINESS,
        provider: 'direct',
        mode: 'takeout',
        externalRef: 'https://order.example.com',
        available: false,
        reportsOrders: false,
        createdAt: '2026-09-28T10:00:00.000Z',
      },
    ],
    providers: [
      { key: 'direct', modes: ['delivery', 'takeout', 'catering'], reportsOrders: false },
      { key: 'acme', modes: ['delivery'], reportsOrders: true },
    ],
  };

  it('offers each provider’s modes that have no active link yet, and drops a provider with none', () => {
    expect(linkableProviders(list)).toEqual([
      { key: 'direct', modes: ['delivery', 'catering'], reportsOrders: false },
      { key: 'acme', modes: ['delivery'], reportsOrders: true },
    ]);
    const full: OrderingLinkList = {
      ...list,
      providers: [{ key: 'direct', modes: ['takeout'], reportsOrders: false }],
    };
    expect(linkableProviders(full)).toEqual([]);
  });

  it('says a link is dormant exactly when the API says its provider is not available', () => {
    const [link] = list.links;
    if (link === undefined) throw new Error('fixture');
    expect(isDormant(link)).toBe(true);
    expect(isDormant({ ...link, available: true })).toBe(false);
  });
});

describe('the draft editor and its reader agree', () => {
  const draft: MenuDraft = {
    name: 'Dinner',
    description: null,
    sections: [
      {
        name: 'Starters',
        description: 'To share',
        items: [
          { name: 'Tomato soup', description: null, priceMinor: 750, dietary: ['vegan'] },
          { name: 'Oysters', description: 'Half dozen', priceMinor: null, dietary: [] },
        ],
      },
      {
        name: 'Mains',
        description: null,
        items: [{ name: 'Steak frites', description: null, priceMinor: 2_600, dietary: [] }],
      },
    ],
  };
  const dietary = [
    { key: 'vegan', label: 'Vegan' },
    { key: 'gluten_free', label: 'Gluten free' },
  ];

  function renderEditor(): HTMLFormElement {
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <DraftEditor
          businessId={BUSINESS}
          importId={IMPORT}
          currency="USD"
          draft={draft}
          dietary={dietary}
          csrfField={<input type="hidden" name="csrf" value="token" />}
        />
      </NextIntlClientProvider>,
    );
    const form = screen.getByRole('form', { name: 'The draft' });
    return form as HTMLFormElement;
  }

  it('reads back exactly the draft it drew', () => {
    const form = renderEditor();
    const parsed = parseDraftForm(new FormData(form), 'USD');
    expect(parsed).toEqual({ ok: true, data: MenuDraftSchema.parse(draft) });
    const data = new FormData(form);
    expect(data.get('businessId')).toBe(BUSINESS);
    expect(data.get('importId')).toBe(IMPORT);
  });

  it('renumbers after a dish is removed and one is added, leaving no gap', () => {
    const form = renderEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Remove the dish Tomato soup' }));
    fireEvent.click(screen.getByTestId('draft-add-dish-1'));
    fireEvent.change(
      screen.getByLabelText('Dish 2', { selector: '[name="section.1.item.1.name"]' }),
      {
        target: { value: 'Chips' },
      },
    );
    fireEvent.change(screen.getByTestId('draft-price-1-1'), { target: { value: '4.5' } });

    const parsed = parseDraftForm(new FormData(form), 'USD');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(
      parsed.data.sections.map((section) =>
        section.items.map((item) => [item.name, item.priceMinor]),
      ),
    ).toEqual([
      [['Oysters', null]],
      [
        ['Steak frites', 2_600],
        ['Chips', 450],
      ],
    ]);
  });

  it('refuses an unreadable price with the path the API uses for it', () => {
    const form = renderEditor();
    fireEvent.change(screen.getByTestId('draft-price-0-1'), { target: { value: 'MP' } });
    const parsed = parseDraftForm(new FormData(form), 'USD');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      const path = parsed.failure.fieldErrors[0]?.path ?? '';
      expect(path).toBe('sections.0.items.1.priceMinor');
      expect(draftErrorPlace(path)).toEqual({ section: 1, item: 2 });
    }
    expect(draftErrorPlace('sections.1.name')).toEqual({ section: 2 });
    expect(draftErrorPlace('name')).toEqual({});
  });

  it('treats a hand-edited count as no more rows than the schema allows', () => {
    const parsed = parseDraftForm(
      formOf([
        ['draft.name', 'X'],
        ['sections', 'lots'],
      ]),
      'USD',
    );
    // No sections read → the schema's own "at least one" refusal, never a crash.
    expect(parsed.ok).toBe(false);
  });
});
