/**
 * A restaurant's menus — sections ("categories"), dishes, prices, dietary
 * marks, popular dishes, dish photos (P98a · `RST-3`; feature map §22 row 5;
 * ADR-132).
 *
 * **Who.** The controller asks `permission.menu.manage` at the business. No
 * feature key sells a menu — §29 sells Menu Vision, not the menu it fills — so
 * nothing here is behind a plan, and the Restaurant Suite's own switch is asked
 * **in the service**, `flags.isOn('restaurant')`, the arrangement the rules
 * file records for a capability §29 sells no tier of (q886).
 *
 * **Dietary marks** are keys of the attributes an administrator catalogued in
 * the taxonomy's `dietary` group (`TAX-3`, whose group is seeded and whose
 * attributes are not): a key outside the catalogue is refused rather than
 * stored, so a filter or a badge built on it later reads only real ones (q885).
 *
 * **Photos** are media the business owns (`MEDIA_LOOKUP`, the P20 product
 * rule), and the public read resolves them through `MEDIA_CARDS`, which answers
 * approved items only — a photo still in moderation is absent, not blurred.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  DIETARY_GROUP_KEY,
  dietaryMarksOf,
  MENU_MAX_ITEMS,
  MENU_MAX_MENUS,
  MENU_MAX_SECTIONS,
  MenuCreateSchema,
  MenuItemWriteSchema,
  MenuSectionWriteSchema,
  MenuUpdateSchema,
  type DietaryMark,
  type FlagContext,
  type Menu,
  type MenuItem,
  type MenuList,
  type MenuSection,
  type MediaView,
  type PublicMenuList,
} from '@jeiger/contracts';

import { MEDIA_CARDS, type MediaCardsPort } from '../../content/media/media-cards.port.js';
import { MEDIA_LOOKUP, type MediaLookupPort } from '../../content/media/media-lookup.port.js';
import { AttributeService } from '../../taxonomy/attributes/attribute.service.js';
import { RestaurantCapabilities } from '../restaurant-capabilities.service.js';
import { RestaurantRejectedError, parse } from '../restaurant.errors.js';
import {
  MenuStore,
  type MenuItemRow,
  type MenuRow,
  type MenuSectionRow,
  type MenuTree,
} from './menu.store.js';

/** The owner type a business's gallery is uploaded under. */
const BUSINESS_MEDIA_OWNER = 'business';

export interface MenuActor {
  readonly userId: string;
  readonly flags: FlagContext;
}

@Injectable()
export class MenuService {
  constructor(
    private readonly store: MenuStore,
    private readonly capabilities: RestaurantCapabilities,
    private readonly attributes: AttributeService,
    @Inject(MEDIA_LOOKUP) private readonly media: MediaLookupPort,
    @Inject(MEDIA_CARDS) private readonly cards: MediaCardsPort,
  ) {}

  /*
   * ------------------------------------------------------------------ reads
   */

  /** Every active menu, as the manager edits it. Reading is never refused for the flag. */
  async list(businessId: string): Promise<MenuList> {
    return { menus: assemble(await this.store.tree(businessId)) };
  }

  /**
   * The menus a guest reads on the listing: a published listing, the suite
   * switched on, approved photos only. Anything else is an empty list rather
   * than a 404, so a page asks without first knowing whether there is a menu.
   */
  async publicMenus(businessId: string, flags: FlagContext): Promise<PublicMenuList> {
    const facts = await this.capabilities.facts(businessId);
    if (facts === undefined || !facts.published) return { menus: [] };
    if (!(await this.capabilities.flagOn(flags))) return { menus: [] };

    const menus = assemble(await this.store.tree(businessId));
    const photoIds = [
      ...new Set(
        menus.flatMap((m) => m.sections.flatMap((s) => s.items.flatMap((i) => i.photoIds))),
      ),
    ];
    const photos =
      photoIds.length === 0 ? new Map<string, MediaView>() : await this.cards.cardsFor(photoIds);
    const photosOf = (ids: readonly string[]): MediaView[] =>
      ids.flatMap((id) => {
        const view = photos.get(id);
        return view === undefined ? [] : [view];
      });
    return {
      menus: menus.map((menu) => ({
        id: menu.id,
        name: menu.name,
        description: menu.description,
        currency: menu.currency,
        position: menu.position,
        updatedAt: menu.updatedAt,
        sections: menu.sections.map((section) => ({
          id: section.id,
          name: section.name,
          description: section.description,
          position: section.position,
          items: section.items.map((item) => ({
            id: item.id,
            name: item.name,
            description: item.description,
            priceMinor: item.priceMinor,
            dietary: item.dietary,
            popular: item.popular,
            available: item.available,
            position: item.position,
            photos: photosOf(item.photoIds),
          })),
        })),
      })),
    };
  }

  /*
   * ----------------------------------------------------------------- menus
   */

  async createMenu(actor: MenuActor, businessId: string, body: unknown): Promise<Menu> {
    const write = parse(MenuCreateSchema, body);
    await this.assertOn(actor);
    const counts = await this.store.counts(businessId, null);
    if (counts.menus >= MENU_MAX_MENUS) {
      throw new RestaurantRejectedError(
        'menu_limit',
        `A restaurant keeps at most ${MENU_MAX_MENUS} menus.`,
        {
          limit: MENU_MAX_MENUS,
        },
      );
    }
    const menu = await this.store.insertMenu(businessId, write, actor.userId);
    return { ...menuView(menu), sections: [] };
  }

  async updateMenu(
    actor: MenuActor,
    businessId: string,
    menuId: string,
    body: unknown,
  ): Promise<Menu> {
    const write = parse(MenuUpdateSchema, body);
    await this.assertOn(actor);
    const menu = await this.store.updateMenu(businessId, menuId, write, actor.userId);
    if (menu === null) throw notFound();
    return this.one(businessId, menu.id);
  }

  /** Archive a menu with everything on it. Never gated: taking a menu down is always allowed. */
  async archiveMenu(actor: MenuActor, businessId: string, menuId: string): Promise<void> {
    if (!(await this.store.archiveMenu(businessId, menuId, actor.userId))) throw notFound();
  }

  /*
   * -------------------------------------------------------------- sections
   */

  async createSection(
    actor: MenuActor,
    businessId: string,
    menuId: string,
    body: unknown,
  ): Promise<MenuSection> {
    const write = parse(MenuSectionWriteSchema, body);
    await this.assertOn(actor);
    const menu = await this.store.findMenu(businessId, menuId);
    if (menu === null) throw notFound();
    const counts = await this.store.counts(businessId, menu.id);
    if (counts.sectionsInMenu >= MENU_MAX_SECTIONS) {
      throw new RestaurantRejectedError(
        'menu_limit',
        `A menu holds at most ${MENU_MAX_SECTIONS} sections.`,
        { limit: MENU_MAX_SECTIONS },
      );
    }
    return {
      ...sectionView(await this.store.insertSection(businessId, menu.id, write)),
      items: [],
    };
  }

  async updateSection(
    actor: MenuActor,
    businessId: string,
    sectionId: string,
    body: unknown,
  ): Promise<MenuSection> {
    const write = parse(MenuSectionWriteSchema, body);
    await this.assertOn(actor);
    const section = await this.store.updateSection(businessId, sectionId, write);
    if (section === null) throw notFound();
    const view = (await this.one(businessId, section.menuId)).sections.find(
      (candidate) => candidate.id === section.id,
    );
    return view ?? { ...sectionView(section), items: [] };
  }

  async archiveSection(businessId: string, sectionId: string): Promise<void> {
    if (!(await this.store.archiveSection(businessId, sectionId))) throw notFound();
  }

  /*
   * ----------------------------------------------------------------- dishes
   */

  async createItem(
    actor: MenuActor,
    businessId: string,
    sectionId: string,
    body: unknown,
  ): Promise<MenuItem> {
    const write = parse(MenuItemWriteSchema, body);
    await this.assertOn(actor);
    const section = await this.store.findSection(businessId, sectionId);
    if (section === null) throw notFound();
    const counts = await this.store.counts(businessId, section.menuId);
    if (counts.itemsInMenu >= MENU_MAX_ITEMS) {
      throw new RestaurantRejectedError(
        'menu_limit',
        `A menu holds at most ${MENU_MAX_ITEMS} dishes.`,
        {
          limit: MENU_MAX_ITEMS,
        },
      );
    }
    await this.assertDietary(write.dietary);
    await this.assertPhotosOwned(businessId, write.photoIds);
    return itemView(await this.store.insertItem(section, write));
  }

  async updateItem(
    actor: MenuActor,
    businessId: string,
    itemId: string,
    body: unknown,
  ): Promise<MenuItem> {
    const write = parse(MenuItemWriteSchema, body);
    await this.assertOn(actor);
    await this.assertDietary(write.dietary);
    await this.assertPhotosOwned(businessId, write.photoIds);
    const item = await this.store.updateItem(businessId, itemId, write);
    if (item === null) throw notFound();
    return itemView(item);
  }

  async archiveItem(businessId: string, itemId: string): Promise<void> {
    if (!(await this.store.archiveItem(businessId, itemId))) throw notFound();
  }

  /*
   * ---------------------------------------------------------------- shared
   */

  /** The catalogued dietary keys, active only. Empty until an administrator writes some. */
  /**
   * The catalogued marks with their labels, in the administrator's order — the
   * one reading the dashboard and the guest's pages use (`dietaryMarksOf`).
   * P99b's dietary skill matches what a caller says against these.
   */
  async dietaryMarks(): Promise<readonly DietaryMark[]> {
    return dietaryMarksOf(await this.attributes.tree({ status: 'active' }));
  }

  async dietaryVocabulary(): Promise<ReadonlySet<string>> {
    const groups = await this.attributes.tree({ status: 'active' });
    const group = groups.find((candidate) => candidate.key === DIETARY_GROUP_KEY);
    return new Set(group?.attributes.map((attribute) => attribute.key) ?? []);
  }

  /** The suite's switch for the caller's market. A throw is off (`flagOn` fails closed). */
  async assertOn(actor: Pick<MenuActor, 'flags'>): Promise<void> {
    if (!(await this.capabilities.flagOn(actor.flags))) {
      throw new RestaurantRejectedError('disabled', 'The Restaurant Suite is not available here.');
    }
  }

  private async assertDietary(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return;
    const known = await this.dietaryVocabulary();
    const unknown = keys.filter((key) => !known.has(key));
    if (unknown.length > 0) {
      throw new RestaurantRejectedError(
        'invalid',
        'Every dietary mark must be one the platform catalogues.',
        { field: 'dietary', unknown },
      );
    }
  }

  private async assertPhotosOwned(businessId: string, photoIds: readonly string[]): Promise<void> {
    if (photoIds.length === 0) return;
    const owned = new Set(await this.media.mediaIdsFor(BUSINESS_MEDIA_OWNER, businessId, 'image'));
    if (photoIds.some((id) => !owned.has(id))) {
      throw new RestaurantRejectedError(
        'invalid',
        'Every dish photo must be one uploaded to this restaurant’s gallery.',
        { field: 'photoIds' },
      );
    }
  }

  private async one(businessId: string, menuId: string): Promise<Menu> {
    const menu = assemble(await this.store.tree(businessId)).find(
      (candidate) => candidate.id === menuId,
    );
    if (menu === undefined) throw notFound();
    return menu;
  }
}

const notFound = (): RestaurantRejectedError =>
  new RestaurantRejectedError('not_found', 'Not found.');

function menuView(row: MenuRow): Omit<Menu, 'sections'> {
  return {
    id: row.id,
    businessId: row.businessId,
    name: row.name,
    description: row.description,
    currency: row.currency,
    position: row.position,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function sectionView(row: MenuSectionRow): Omit<MenuSection, 'items'> {
  return {
    id: row.id,
    menuId: row.menuId,
    name: row.name,
    description: row.description,
    position: row.position,
  };
}

function itemView(row: MenuItemRow): MenuItem {
  return {
    id: row.id,
    sectionId: row.sectionId,
    name: row.name,
    description: row.description,
    priceMinor: row.priceMinor,
    dietary: [...row.dietary],
    popular: row.popular,
    photoIds: [...row.photoIds],
    available: row.available,
    position: row.position,
  };
}

/** The store's three flat lists as the nested view, keeping the store's order. */
export function assemble(tree: MenuTree): Menu[] {
  return tree.menus.map((menu) =>
    Object.assign(menuView(menu), {
      sections: tree.sections
        .filter((section) => section.menuId === menu.id)
        .map((section) =>
          Object.assign(sectionView(section), {
            items: tree.items.filter((item) => item.sectionId === section.id).map(itemView),
          }),
        ),
    }),
  );
}
