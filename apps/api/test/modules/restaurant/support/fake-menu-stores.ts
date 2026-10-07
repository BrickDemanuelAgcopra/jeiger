/**
 * P98a's two stores as maps — `MenuStore` and `OrderingStore`, the methods the
 * services call and nothing else. What PostgreSQL decides is modelled where a
 * service's correctness rests on it: `status = 'active'` scoping and
 * `business_id` on every read, the archive cascades, the one-active-link
 * unique index, and `ON CONFLICT DO NOTHING` on a provider's order id.
 */

import { randomUUID } from 'node:crypto';

import type {
  MenuCreate,
  MenuDraft,
  MenuItemWrite,
  MenuSectionWrite,
  MenuUpdate,
  OrderReferralSurface,
  OrderingMode,
} from '@jeiger/contracts';

import type {
  MenuCounts,
  MenuImportRow,
  MenuItemRow,
  MenuRow,
  MenuSectionRow,
  MenuTree,
} from '../../../../src/modules/restaurant/menus/menu.store.js';
import type {
  NewRestaurantOrder,
  OrderReferralRow,
  OrderingLinkRow,
  RestaurantOrderRow,
} from '../../../../src/modules/restaurant/ordering/ordering.store.js';

type Status = 'active' | 'archived';
type Stored<T> = { -readonly [K in keyof T]: T[K] } & { status: Status };

export class FakeMenuStore {
  readonly menus = new Map<string, Stored<MenuRow>>();
  readonly sections = new Map<string, Stored<MenuSectionRow>>();
  readonly items = new Map<string, Stored<MenuItemRow>>();
  readonly imports = new Map<string, MenuImportRow & { createdBy: string | null }>();
  async tree(businessId: string): Promise<MenuTree> {
    const active = <T extends { status: Status; businessId: string; position: number }>(
      rows: Iterable<T>,
    ) =>
      [...rows]
        .filter((row) => row.businessId === businessId && row.status === 'active')
        .toSorted((a, b) => a.position - b.position);
    return {
      menus: active(this.menus.values()),
      sections: active(this.sections.values()),
      items: active(this.items.values()),
    };
  }

  async findMenu(businessId: string, menuId: string): Promise<MenuRow | null> {
    const row = this.menus.get(menuId);
    return row?.businessId === businessId && row.status === 'active' ? row : null;
  }

  async findSection(businessId: string, sectionId: string): Promise<MenuSectionRow | null> {
    const row = this.sections.get(sectionId);
    return row?.businessId === businessId && row.status === 'active' ? row : null;
  }

  async findItem(businessId: string, itemId: string): Promise<MenuItemRow | null> {
    const row = this.items.get(itemId);
    return row?.businessId === businessId && row.status === 'active' ? row : null;
  }

  async counts(businessId: string, menuId: string | null): Promise<MenuCounts> {
    const live = <T extends { status: Status; businessId: string }>(rows: Iterable<T>) =>
      [...rows].filter((row) => row.businessId === businessId && row.status === 'active');
    return {
      menus: live(this.menus.values()).length,
      sectionsInMenu: live(this.sections.values()).filter((row) => row.menuId === menuId).length,
      itemsInMenu: live(this.items.values()).filter((row) => row.menuId === menuId).length,
    };
  }

  async insertMenu(businessId: string, write: MenuCreate): Promise<MenuRow> {
    const row: Stored<MenuRow> = {
      id: randomUUID(),
      businessId,
      name: write.name,
      description: write.description,
      currency: write.currency,
      position: write.position,
      updatedAt: new Date(),
      status: 'active',
    };
    this.menus.set(row.id, row);
    return row;
  }

  async updateMenu(businessId: string, menuId: string, write: MenuUpdate): Promise<MenuRow | null> {
    const row = await this.findMenu(businessId, menuId);
    if (row === null) return null;
    Object.assign(row, write, { updatedAt: new Date() });
    return row;
  }

  async archiveMenu(businessId: string, menuId: string): Promise<boolean> {
    const row = this.menus.get(menuId);
    if (row?.businessId !== businessId || row.status !== 'active') return false;
    row.status = 'archived';
    for (const section of this.sections.values())
      if (section.menuId === menuId) section.status = 'archived';
    for (const item of this.items.values()) if (item.menuId === menuId) item.status = 'archived';
    return true;
  }

  async insertSection(
    businessId: string,
    menuId: string,
    write: MenuSectionWrite,
  ): Promise<MenuSectionRow> {
    const row: Stored<MenuSectionRow> = {
      id: randomUUID(),
      menuId,
      businessId,
      name: write.name,
      description: write.description,
      position: write.position,
      status: 'active',
    };
    this.sections.set(row.id, row);
    return row;
  }

  async updateSection(
    businessId: string,
    sectionId: string,
    write: MenuSectionWrite,
  ): Promise<MenuSectionRow | null> {
    const row = await this.findSection(businessId, sectionId);
    if (row === null) return null;
    Object.assign(row, write);
    return row;
  }

  async archiveSection(businessId: string, sectionId: string): Promise<boolean> {
    const row = this.sections.get(sectionId);
    if (row?.businessId !== businessId || row.status !== 'active') return false;
    row.status = 'archived';
    for (const item of this.items.values())
      if (item.sectionId === sectionId) item.status = 'archived';
    return true;
  }

  async insertItem(section: MenuSectionRow, write: MenuItemWrite): Promise<MenuItemRow> {
    const row: Stored<MenuItemRow> = {
      id: randomUUID(),
      sectionId: section.id,
      menuId: section.menuId,
      businessId: section.businessId,
      ...write,
      dietary: [...write.dietary],
      photoIds: [...write.photoIds],
      status: 'active',
    };
    this.items.set(row.id, row);
    return row;
  }

  async updateItem(
    businessId: string,
    itemId: string,
    write: MenuItemWrite,
  ): Promise<MenuItemRow | null> {
    const row = await this.findItem(businessId, itemId);
    if (row === null) return null;
    Object.assign(row, write);
    return row;
  }

  async archiveItem(businessId: string, itemId: string): Promise<boolean> {
    const row = this.items.get(itemId);
    if (row?.businessId !== businessId || row.status !== 'active') return false;
    row.status = 'archived';
    return true;
  }

  async insertImport(input: {
    businessId: string;
    mediaId: string;
    currency: string;
    draft: MenuDraft;
    unmatchedDietary: readonly string[];
    createdBy: string;
  }): Promise<MenuImportRow> {
    const row = {
      id: randomUUID(),
      businessId: input.businessId,
      mediaId: input.mediaId,
      currency: input.currency,
      status: 'draft' as const,
      draft: input.draft,
      unmatchedDietary: [...input.unmatchedDietary],
      appliedMenuId: null,
      createdAt: new Date(),
      createdBy: input.createdBy,
    };
    this.imports.set(row.id, row);
    return row;
  }

  async findImport(businessId: string, importId: string): Promise<MenuImportRow | null> {
    const row = this.imports.get(importId);
    return row?.businessId === businessId ? row : null;
  }

  async openImports(businessId: string, limit: number): Promise<MenuImportRow[]> {
    return [...this.imports.values()]
      .filter((row) => row.businessId === businessId && row.status === 'draft')
      .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit);
  }

  async applyImport(
    businessId: string,
    importId: string,
    draft: MenuDraft,
  ): Promise<MenuImportRow | null> {
    const row = this.imports.get(importId);
    if (row?.businessId !== businessId || row.status !== 'draft') return null;
    const menu = await this.insertMenu(businessId, {
      name: draft.name,
      description: draft.description,
      currency: row.currency,
      position: 0,
    });
    /* oxlint-disable no-await-in-loop -- a map; the order is the draft's. */
    for (const [sectionIndex, section] of draft.sections.entries()) {
      const saved = await this.insertSection(businessId, menu.id, {
        name: section.name,
        description: section.description,
        position: sectionIndex,
      });
      for (const [itemIndex, item] of section.items.entries()) {
        await this.insertItem(saved, {
          ...item,
          popular: false,
          photoIds: [],
          available: true,
          position: itemIndex,
        });
      }
    }
    /* oxlint-enable no-await-in-loop */
    const applied = { ...row, status: 'applied' as const, appliedMenuId: menu.id, draft };
    this.imports.set(importId, applied);
    return applied;
  }

  async discardImport(businessId: string, importId: string): Promise<MenuImportRow | null> {
    const row = this.imports.get(importId);
    if (row?.businessId !== businessId || row.status !== 'draft') return null;
    const discarded = { ...row, status: 'discarded' as const };
    this.imports.set(importId, discarded);
    return discarded;
  }
}

export class FakeOrderingStore {
  readonly linkRows = new Map<string, OrderingLinkRow & { status: Status }>();
  readonly referrals = new Map<string, OrderReferralRow>();
  readonly orders = new Map<string, RestaurantOrderRow>();

  async links(businessId: string): Promise<OrderingLinkRow[]> {
    return [...this.linkRows.values()].filter(
      (row) => row.businessId === businessId && row.status === 'active',
    );
  }

  async findLink(businessId: string, linkId: string): Promise<OrderingLinkRow | null> {
    const row = this.linkRows.get(linkId);
    return row?.businessId === businessId && row.status === 'active' ? row : null;
  }

  async insertLink(input: {
    businessId: string;
    provider: string;
    mode: OrderingMode;
    externalRef: string;
  }): Promise<OrderingLinkRow> {
    const clash = [...this.linkRows.values()].some(
      (row) =>
        row.status === 'active' &&
        row.businessId === input.businessId &&
        row.provider === input.provider &&
        row.mode === input.mode,
    );
    if (clash) throw Object.assign(new Error('duplicate key'), { code: '23505' });
    const row = {
      id: randomUUID(),
      businessId: input.businessId,
      provider: input.provider,
      mode: input.mode,
      externalRef: input.externalRef,
      createdAt: new Date(),
      status: 'active' as const,
    };
    this.linkRows.set(row.id, row);
    return row;
  }

  async archiveLink(businessId: string, linkId: string): Promise<boolean> {
    const row = this.linkRows.get(linkId);
    if (row?.businessId !== businessId || row.status !== 'active') return false;
    row.status = 'archived';
    return true;
  }

  async insertReferral(
    link: OrderingLinkRow,
    surface: OrderReferralSurface,
    createdAt = new Date(),
  ): Promise<OrderReferralRow> {
    const row: OrderReferralRow = {
      id: randomUUID(),
      businessId: link.businessId,
      linkId: link.id,
      provider: link.provider,
      mode: link.mode,
      surface,
      createdAt,
    };
    this.referrals.set(row.id, row);
    return row;
  }

  async findReferral(referralId: string): Promise<OrderReferralRow | null> {
    return this.referrals.get(referralId) ?? null;
  }

  async findOrder(provider: string, providerOrderId: string): Promise<RestaurantOrderRow | null> {
    return this.orders.get(`${provider}:${providerOrderId}`) ?? null;
  }

  async insertOrder(order: NewRestaurantOrder): Promise<boolean> {
    const key = `${order.provider}:${order.providerOrderId}`;
    if (this.orders.has(key)) return false;
    this.orders.set(key, {
      id: randomUUID(),
      businessId: order.businessId,
      provider: order.provider,
      providerOrderId: order.providerOrderId,
      referralId: order.referralId,
      subtotalMinor: order.subtotalMinor,
      currency: order.currency,
      commissionMinor: order.commissionMinor,
      transactionId: order.transactionId,
      status: 'completed',
      reconciliation: 'unreconciled',
    });
    return true;
  }

  async cancelOrder(orderId: string): Promise<boolean> {
    for (const [key, row] of this.orders) {
      if (row.id === orderId && row.status === 'completed') {
        this.orders.set(key, { ...row, status: 'cancelled' });
        return true;
      }
    }
    return false;
  }
}
