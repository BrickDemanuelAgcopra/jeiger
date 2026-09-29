/**
 * P98a · `RST-3` — menus and Menu Vision.
 *
 * **Acceptance: "menu import from fixture image with mocked vision".** The
 * fixture is a real PNG of a printed menu (`fixtures/menu.png`); the vision
 * provider is mocked **through the real `AiService`** (the P84a rule), so the
 * claims about what reaches a vendor — the fixture's own bytes, the currency
 * and the catalogued dietary keys, and nothing else — are claims about the
 * engine's request, not about a fake port.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MenuDraftSchema, MenuImportListSchema, type MediaView } from '@jeiger/contracts';

import { AiService } from '../../../src/modules/ai/ai.service.js';
import { GuardrailsService } from '../../../src/modules/ai/guardrails/guardrails.service.js';
import { MenuService } from '../../../src/modules/restaurant/menus/menu.service.js';
import {
  MenuVisionService,
  readMenu,
} from '../../../src/modules/restaurant/menus/menu-vision.service.js';
import { RestaurantRejectedError } from '../../../src/modules/restaurant/restaurant.errors.js';
import type { RestaurantCapabilities } from '../../../src/modules/restaurant/restaurant-capabilities.service.js';
import {
  FakeAiProvider,
  FakeEntitlements,
  FakePromptStore,
  FakeProviderRegistry,
  FakeUsageService,
  promptRow,
} from '../ai/support/ai-fakes.js';
import { FakeConfigStore } from '../business/support/fakes.js';
import { openIntegrationGate } from '../../support/integration-gate.js';
import { FakeMenuStore } from './support/fake-menu-stores.js';

const BUSINESS = '98989898-0000-4000-8000-000000000001';
const OTHER_BUSINESS = '98989898-0000-4000-8000-000000000002';
const OWNER = '98989898-0000-4000-8000-000000000003';
const MANAGER = '98989898-0000-4000-8000-000000000004';
const MENU_PHOTO = '98989898-0000-4000-8000-000000000005';
const DISH_PHOTO = '98989898-0000-4000-8000-000000000006';
const PENDING_PHOTO = '98989898-0000-4000-8000-000000000007';
const STRANGER_PHOTO = '98989898-0000-4000-8000-000000000008';

const FIXTURE = readFileSync(join(import.meta.dirname, 'fixtures', 'menu.png'));

/** What a vision model reads off `fixtures/menu.png`, fenced as models fence it. */
const VISION_ANSWER = [
  '```json',
  JSON.stringify({
    name: 'The Old Hall — Dinner',
    sections: [
      {
        name: 'Starters',
        items: [
          { name: 'Tomato soup', price: '$7.50', dietary: ['vegan'] },
          { name: 'Oysters, half dozen', price: 'market price' },
        ],
      },
      {
        name: 'Mains',
        items: [
          {
            name: 'Mushroom risotto',
            price: '$18',
            dietary: ['vegetarian', 'gluten free', 'organic'],
          },
          { name: 'Steak frites', description: '', price: '$26.00', confidence: 0.9 },
        ],
      },
    ],
  }),
  '```',
].join('\n');

const actor = { userId: MANAGER, flags: {} };

function rejection(reason: string) {
  return expect.objectContaining({ name: 'RestaurantRejectedError', reason });
}

interface Setup {
  readonly store: FakeMenuStore;
  readonly menus: MenuService;
  readonly vision: MenuVisionService;
  readonly provider: FakeAiProvider;
  readonly capabilities: {
    flagOn: ReturnType<typeof vi.fn>;
    assertMenuVision: ReturnType<typeof vi.fn>;
  };
  readonly pixels: { asked: { ownerType: string; ownerId: string; ids: readonly string[] }[] };
}

function setup(
  options: {
    flagOn?: boolean;
    published?: boolean;
    menuVisionAllowed?: boolean;
    answer?: string;
    prompts?: 'registered' | 'none' | 'chat';
    engine?: 'real' | 'never' | 'off';
    config?: Record<string, unknown>;
  } = {},
): Setup {
  const store = new FakeMenuStore();
  const facts = {
    businessId: BUSINESS,
    name: 'The Old Hall',
    published: options.published ?? true,
    ownerUserId: OWNER,
    categoryIds: ['category-restaurants'],
    coordinates: null,
    country: 'US',
    timezone: 'America/New_York',
  };
  const capabilities = {
    flagOn: vi.fn(async () => options.flagOn ?? true),
    facts: vi.fn(async (id: string) => (id === BUSINESS ? facts : undefined)),
    assertMenuVision: vi.fn(async () => {
      if (options.menuVisionAllowed === false) {
        throw new RestaurantRejectedError('not_eligible', 'no', { featureKey: 'menu_vision' });
      }
      return facts;
    }),
    ownerContext: vi.fn(async () => ({
      userId: OWNER,
      audience: 'business' as const,
      roles: ['business_owner'],
      categoryIds: facts.categoryIds,
      country: 'US',
    })),
  };
  const attributes = {
    tree: vi.fn(async () => [
      {
        key: 'amenities',
        attributes: [{ key: 'wifi' }],
      },
      {
        key: 'dietary',
        attributes: [{ key: 'vegan' }, { key: 'vegetarian' }, { key: 'gluten_free' }],
      },
    ]),
  };
  const media = {
    mediaIdsFor: vi.fn(async (ownerType: string, ownerId: string) =>
      ownerType === 'business' && ownerId === BUSINESS
        ? [MENU_PHOTO, DISH_PHOTO, PENDING_PHOTO]
        : [STRANGER_PHOTO],
    ),
  };
  const cards = {
    cardsFor: vi.fn(
      async (ids: readonly string[]) =>
        new Map(
          ids
            .filter((id) => id === DISH_PHOTO)
            .map((id) => [id, { id, url: `https://cdn.test/${id}.webp` } as unknown as MediaView]),
        ),
    ),
  };
  const pixels = {
    asked: [] as { ownerType: string; ownerId: string; ids: readonly string[] }[],
    async bytesFor(ownerType: string, ownerId: string, ids: readonly string[]) {
      this.asked.push({ ownerType, ownerId, ids: [...ids] });
      return new Map(
        ids
          .filter((id) => ownerType === 'business' && ownerId === BUSINESS && id === MENU_PHOTO)
          .map((id) => [
            id,
            { mediaId: id, data: FIXTURE, mimeType: 'image/png', width: 800, height: 800 },
          ]),
      );
    },
  };

  const config = new FakeConfigStore({ 'ai.model_pricing': {}, ...options.config } as never);
  const provider = new FakeAiProvider({
    answer: options.answer ?? VISION_ANSWER,
    capabilities: ['chat', 'vision'],
  });
  const prompt = promptRow({
    key: 'restaurant.menu_vision',
    featureKey: 'menu_vision',
    capability: options.prompts === 'chat' ? 'chat' : 'vision',
    template: 'Read this menu. Prices in {{currency}}. Dietary keys: {{dietary}}.',
  } as never);
  const ai = new AiService(
    new FakePromptStore(options.prompts === 'none' ? [] : [prompt]) as never,
    new FakeProviderRegistry(provider) as never,
    new GuardrailsService(),
    new FakeUsageService() as never,
    config as never,
    new FakeEntitlements() as never,
    openIntegrationGate(),
  );
  const engine =
    options.engine === 'never'
      ? { isEnabled: async () => true, vision: () => new Promise(() => undefined) }
      : options.engine === 'off'
        ? { isEnabled: async () => false }
        : ai;

  const menus = new MenuService(
    store as never,
    capabilities as unknown as RestaurantCapabilities,
    attributes as never,
    media as never,
    cards as never,
  );
  const vision = new MenuVisionService(
    store as never,
    menus,
    capabilities as unknown as RestaurantCapabilities,
    config as never,
    engine as never,
    pixels as never,
  );
  return { store, menus, vision, provider, capabilities, pixels };
}

describe('the menu manager (P98a · RST-3)', () => {
  let s: Setup;

  beforeEach(() => {
    s = setup();
  });

  async function seeded() {
    const menu = await s.menus.createMenu(actor, BUSINESS, { name: 'Dinner', currency: 'USD' });
    const section = await s.menus.createSection(actor, BUSINESS, menu.id, { name: 'Mains' });
    const item = await s.menus.createItem(actor, BUSINESS, section.id, {
      name: 'Risotto',
      priceMinor: 1800,
      dietary: ['vegetarian', 'gluten_free'],
      popular: true,
      photoIds: [DISH_PHOTO, PENDING_PHOTO],
    });
    return { menu, section, item };
  }

  it('builds a menu of sections and dishes, prices in minor units of the menu’s currency', async () => {
    const { menu, section, item } = await seeded();

    const { menus } = await s.menus.list(BUSINESS);
    expect(menus).toHaveLength(1);
    expect(menus[0]).toMatchObject({ id: menu.id, currency: 'USD', name: 'Dinner' });
    expect(menus[0]?.sections[0]).toMatchObject({ id: section.id, name: 'Mains' });
    expect(menus[0]?.sections[0]?.items[0]).toEqual({
      id: item.id,
      sectionId: section.id,
      name: 'Risotto',
      description: null,
      priceMinor: 1800,
      dietary: ['vegetarian', 'gluten_free'],
      popular: true,
      photoIds: [DISH_PHOTO, PENDING_PHOTO],
      available: true,
      position: 0,
    });
  });

  it('refuses a dietary key the taxonomy’s dietary group does not catalogue', async () => {
    const { section } = await seeded();

    // `wifi` is catalogued — in another group. A mark is only a dietary mark
    // if an administrator filed it under `dietary`.
    await expect(
      s.menus.createItem(actor, BUSINESS, section.id, { name: 'Soup', dietary: ['wifi'] }),
    ).rejects.toEqual(rejection('invalid'));
    await expect(
      s.menus.createItem(actor, BUSINESS, section.id, { name: 'Soup', dietary: ['keto'] }),
    ).rejects.toMatchObject({ details: { field: 'dietary', unknown: ['keto'] } });
  });

  it('refuses a dish photo that is not in this restaurant’s own gallery', async () => {
    const { section } = await seeded();

    await expect(
      s.menus.createItem(actor, BUSINESS, section.id, { name: 'Soup', photoIds: [STRANGER_PHOTO] }),
    ).rejects.toMatchObject({ reason: 'invalid', details: { field: 'photoIds' } });
  });

  it('never re-denominates a menu', async () => {
    const { menu } = await seeded();

    await expect(
      s.menus.updateMenu(actor, BUSINESS, menu.id, { name: 'Dinner', currency: 'EUR' }),
    ).rejects.toEqual(rejection('invalid'));
  });

  it('refuses every write while the Restaurant Suite is off, and still archives', async () => {
    const { menu } = await seeded();
    s.capabilities.flagOn.mockResolvedValue(false);

    await expect(
      s.menus.createMenu(actor, BUSINESS, { name: 'Lunch', currency: 'USD' }),
    ).rejects.toEqual(rejection('disabled'));
    await expect(s.menus.createSection(actor, BUSINESS, menu.id, { name: 'X' })).rejects.toEqual(
      rejection('disabled'),
    );
    // Taking a menu down is never gated.
    await s.menus.archiveMenu(actor, BUSINESS, menu.id);
    expect((await s.menus.list(BUSINESS)).menus).toEqual([]);
  });

  it('archives a menu with its sections and dishes, and answers not_found for another business', async () => {
    const { menu, section, item } = await seeded();

    await expect(s.menus.archiveMenu(actor, OTHER_BUSINESS, menu.id)).rejects.toEqual(
      rejection('not_found'),
    );
    await s.menus.archiveMenu(actor, BUSINESS, menu.id);
    expect(s.store.sections.get(section.id)?.status).toBe('archived');
    expect(s.store.items.get(item.id)?.status).toBe('archived');
    await expect(s.menus.archiveMenu(actor, BUSINESS, menu.id)).rejects.toEqual(
      rejection('not_found'),
    );
  });

  it('holds a restaurant to the menu limit', async () => {
    for (let index = 0; index < 20; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- the limit is counted one write at a time.
      await s.menus.createMenu(actor, BUSINESS, { name: `Menu ${index}`, currency: 'USD' });
    }
    await expect(
      s.menus.createMenu(actor, BUSINESS, { name: 'One more', currency: 'USD' }),
    ).rejects.toMatchObject({ reason: 'menu_limit', details: { limit: 20 } });
  });

  describe('the public read', () => {
    it('shows approved photos only, and nothing an archived row held', async () => {
      const { section } = await seeded();
      const gone = await s.menus.createItem(actor, BUSINESS, section.id, { name: 'Gone' });
      await s.menus.archiveItem(BUSINESS, gone.id);

      const { menus } = await s.menus.publicMenus(BUSINESS, {});
      const items = menus[0]?.sections[0]?.items ?? [];
      expect(items.map((item) => item.name)).toEqual(['Risotto']);
      // PENDING_PHOTO is the owner's and still in moderation: absent, not blurred.
      expect(items[0]?.photos.map((photo) => photo.id)).toEqual([DISH_PHOTO]);
      expect(items[0]).not.toHaveProperty('photoIds');
      expect(menus[0]).not.toHaveProperty('businessId');
    });

    it('is empty for an unpublished listing, an unknown one, or with the suite off', async () => {
      await seeded();
      expect(await s.menus.publicMenus(OTHER_BUSINESS, {})).toEqual({ menus: [] });
      s.capabilities.flagOn.mockResolvedValue(false);
      expect(await s.menus.publicMenus(BUSINESS, {})).toEqual({ menus: [] });

      const hidden = setup({ published: false });
      await hidden.menus.createMenu(actor, BUSINESS, { name: 'Dinner', currency: 'USD' });
      expect(await hidden.menus.publicMenus(BUSINESS, {})).toEqual({ menus: [] });
    });
  });
});

describe('Menu Vision (P98a · RST-3) — the acceptance import', () => {
  it('reads the fixture photograph through the mocked vision provider into a reviewed-shape draft', async () => {
    const s = setup();

    const imported = await s.vision.import(actor, BUSINESS, {
      mediaId: MENU_PHOTO,
      currency: 'USD',
    });

    // The fixture's own bytes reached the vendor — the derived variant
    // `MEDIA_PIXELS` handed over, asked of this business's gallery.
    expect(s.pixels.asked).toEqual([
      { ownerType: 'business', ownerId: BUSINESS, ids: [MENU_PHOTO] },
    ]);
    const request = s.provider.chatRequests.at(-1) as unknown as {
      images?: { data: Buffer; mimeType: string }[];
    };
    expect(request.images).toHaveLength(1);
    expect(request.images?.[0]?.mimeType).toBe('image/png');
    expect(request.images?.[0]?.data.equals(FIXTURE)).toBe(true);
    // The prompt carries the currency and the catalogued dietary keys, nothing else.
    expect(s.provider.lastPrompt).toBe(
      'Read this menu. Prices in USD. Dietary keys: vegan, vegetarian, gluten_free.',
    );

    expect(imported).toMatchObject({
      businessId: BUSINESS,
      mediaId: MENU_PHOTO,
      currency: 'USD',
      status: 'draft',
      appliedMenuId: null,
      unmatchedDietary: ['organic'],
    });
    expect(imported.draft).toEqual({
      name: 'The Old Hall — Dinner',
      description: null,
      sections: [
        {
          name: 'Starters',
          description: null,
          items: [
            { name: 'Tomato soup', description: null, priceMinor: 750, dietary: ['vegan'] },
            // "market price" is not a number, so no number is invented.
            { name: 'Oysters, half dozen', description: null, priceMinor: null, dietary: [] },
          ],
        },
        {
          name: 'Mains',
          description: null,
          items: [
            {
              name: 'Mushroom risotto',
              description: null,
              priceMinor: 1800,
              dietary: ['vegetarian', 'gluten_free'],
            },
            { name: 'Steak frites', description: null, priceMinor: 2600, dietary: [] },
          ],
        },
      ],
    });
    // Nothing is published by a model.
    expect((await s.menus.list(BUSINESS)).menus).toEqual([]);
  });

  it('publishes the reviewed draft as a new menu, once', async () => {
    const s = setup();
    const imported = await s.vision.import(actor, BUSINESS, {
      mediaId: MENU_PHOTO,
      currency: 'USD',
    });
    const reviewed = MenuDraftSchema.parse({
      ...imported.draft,
      name: 'Dinner',
      sections: imported.draft.sections.map((section) => ({
        ...section,
        items: section.items.map((item) =>
          item.name.startsWith('Oysters') ? { ...item, priceMinor: 2400 } : item,
        ),
      })),
    });

    const applied = await s.vision.apply(actor, BUSINESS, imported.id, reviewed);

    expect(applied.status).toBe('applied');
    const { menus } = await s.menus.list(BUSINESS);
    expect(menus).toHaveLength(1);
    expect(menus[0]?.id).toBe(applied.appliedMenuId);
    expect(menus[0]?.currency).toBe('USD');
    expect(menus[0]?.name).toBe('Dinner');
    expect(menus[0]?.sections.flatMap((x) => x.items.map((i) => [i.name, i.priceMinor]))).toEqual([
      ['Tomato soup', 750],
      ['Oysters, half dozen', 2400],
      ['Mushroom risotto', 1800],
      ['Steak frites', 2600],
    ]);
    await expect(s.vision.apply(actor, BUSINESS, imported.id, reviewed)).rejects.toMatchObject({
      reason: 'import_closed',
      details: { status: 'applied' },
    });
    await expect(s.vision.discard(BUSINESS, imported.id)).rejects.toEqual(
      rejection('import_closed'),
    );
  });

  it('refuses a reviewed draft carrying a dietary key nobody catalogued', async () => {
    const s = setup();
    const imported = await s.vision.import(actor, BUSINESS, {
      mediaId: MENU_PHOTO,
      currency: 'USD',
    });
    const edited = {
      ...imported.draft,
      sections: [
        { name: 'Mains', description: null, items: [{ name: 'Pie', dietary: ['organic'] }] },
      ],
    };

    await expect(s.vision.apply(actor, BUSINESS, imported.id, edited)).rejects.toMatchObject({
      reason: 'invalid',
      details: { unknown: ['organic'] },
    });
    expect(s.store.imports.get(imported.id)?.status).toBe('draft');
  });

  it('discards a draft without writing a menu', async () => {
    const s = setup();
    const imported = await s.vision.import(actor, BUSINESS, {
      mediaId: MENU_PHOTO,
      currency: 'USD',
    });

    expect((await s.vision.discard(BUSINESS, imported.id)).status).toBe('discarded');
    expect((await s.menus.list(BUSINESS)).menus).toEqual([]);
    await expect(s.vision.get(OTHER_BUSINESS, imported.id)).rejects.toEqual(rejection('not_found'));
  });

  it('lists the drafts still waiting for review, newest first, and nobody else’s (P98b)', async () => {
    const s = setup();
    const first = await s.vision.import(actor, BUSINESS, { mediaId: MENU_PHOTO, currency: 'USD' });
    const second = await s.vision.import(actor, BUSINESS, { mediaId: MENU_PHOTO, currency: 'EUR' });
    const stored = s.store.imports.get(first.id);
    if (stored !== undefined) {
      s.store.imports.set(first.id, { ...stored, createdAt: new Date(Date.now() - 60_000) });
    }
    const third = await s.vision.import(actor, BUSINESS, { mediaId: MENU_PHOTO, currency: 'GBP' });
    await s.vision.discard(BUSINESS, third.id);

    const { imports } = await s.vision.openDrafts(BUSINESS);
    expect(imports.map((row) => row.id)).toEqual([second.id, first.id]);
    expect(MenuImportListSchema.parse({ imports })).toBeTruthy();
    expect((await s.vision.openDrafts(OTHER_BUSINESS)).imports).toEqual([]);

    await s.vision.apply(actor, BUSINESS, second.id, second.draft);
    expect((await s.vision.openDrafts(BUSINESS)).imports.map((row) => row.id)).toEqual([first.id]);
  });

  describe('refusals — each before anything is stored', () => {
    it('asks the owner’s plan before any photograph is read', async () => {
      const s = setup({ menuVisionAllowed: false });

      await expect(
        s.vision.import(actor, BUSINESS, { mediaId: MENU_PHOTO, currency: 'USD' }),
      ).rejects.toMatchObject({ reason: 'not_eligible', details: { featureKey: 'menu_vision' } });
      expect(s.pixels.asked).toEqual([]);
      expect(s.provider.callCount).toBe(0);
    });

    it('refuses with the suite off before asking the plan', async () => {
      const s = setup({ flagOn: false });

      await expect(
        s.vision.import(actor, BUSINESS, { mediaId: MENU_PHOTO, currency: 'USD' }),
      ).rejects.toEqual(rejection('disabled'));
      expect(s.capabilities.assertMenuVision).not.toHaveBeenCalled();
    });

    it('sends nothing to a vendor while the prompt ships unregistered', async () => {
      const s = setup({ prompts: 'none' });

      await expect(
        s.vision.import(actor, BUSINESS, { mediaId: MENU_PHOTO, currency: 'USD' }),
      ).rejects.toMatchObject({
        reason: 'vision_unavailable',
        details: { cause: 'unknown_prompt' },
      });
      expect(s.provider.callCount).toBe(0);
      expect(s.store.imports.size).toBe(0);
    });

    it('refuses a chat prompt reached through vision', async () => {
      const s = setup({ prompts: 'chat' });

      await expect(
        s.vision.import(actor, BUSINESS, { mediaId: MENU_PHOTO, currency: 'USD' }),
      ).rejects.toMatchObject({
        reason: 'vision_unavailable',
        details: { cause: 'unknown_prompt' },
      });
      expect(s.provider.callCount).toBe(0);
    });

    it('answers vision_unavailable when AI is off', async () => {
      const s = setup({ engine: 'off' });

      await expect(
        s.vision.import(actor, BUSINESS, { mediaId: MENU_PHOTO, currency: 'USD' }),
      ).rejects.toMatchObject({ reason: 'vision_unavailable', details: { cause: 'disabled' } });
    });

    it('gives up at `menu.vision_timeout_ms`', async () => {
      const s = setup({ engine: 'never', config: { 'menu.vision_timeout_ms': 100 } });

      await expect(
        s.vision.import(actor, BUSINESS, { mediaId: MENU_PHOTO, currency: 'USD' }),
      ).rejects.toMatchObject({ reason: 'vision_unavailable', details: { cause: 'timeout' } });
      expect(s.store.imports.size).toBe(0);
    });

    it('answers vision_unreadable for prose, and stores nothing', async () => {
      const s = setup({ answer: 'This looks like a lovely dinner menu!' });

      await expect(
        s.vision.import(actor, BUSINESS, { mediaId: MENU_PHOTO, currency: 'USD' }),
      ).rejects.toEqual(rejection('vision_unreadable'));
      expect(s.store.imports.size).toBe(0);
    });

    it('refuses a photograph from somebody else’s gallery without calling the model', async () => {
      const s = setup();

      await expect(
        s.vision.import(actor, BUSINESS, { mediaId: STRANGER_PHOTO, currency: 'USD' }),
      ).rejects.toMatchObject({ reason: 'invalid', details: { field: 'mediaId' } });
      expect(s.provider.callCount).toBe(0);
    });
  });
});

describe('readMenu', () => {
  const vocabulary = new Set(['vegan', 'gluten_free']);

  it('answers null for anything that is not one JSON menu', () => {
    expect(readMenu('Here is the menu: {"sections":[]}', 'USD', vocabulary)).toBeNull();
    expect(readMenu('{"sections":[]}', 'USD', vocabulary)).toBeNull();
    expect(readMenu('{"sections":[{"items":[]}]}', 'USD', vocabulary)).toBeNull();
  });

  it('names an unnamed menu and normalises a dietary word to its key', () => {
    const read = readMenu(
      JSON.stringify({
        sections: [
          { name: 'All day', items: [{ name: 'Salad', dietary: ['Gluten-Free', 'VEGAN'] }] },
        ],
      }),
      'USD',
      vocabulary,
    );
    expect(read?.draft.name).toBe('Menu');
    expect(read?.draft.sections[0]?.items[0]?.dietary).toEqual(['gluten_free', 'vegan']);
    expect(read?.unmatchedDietary).toEqual([]);
  });
});
