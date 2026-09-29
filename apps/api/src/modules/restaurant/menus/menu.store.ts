/**
 * The only code that reads or writes `restaurant_menus`,
 * `restaurant_menu_sections`, `restaurant_menu_items` and
 * `restaurant_menu_imports` (P98a · `RST-3`; ADR-132).
 *
 * Raw, parameterised SQL and no TypeORM entities — the arrangement P97a chose
 * for the floor (ADR-130 §7). Every read is scoped by `business_id`, so an id
 * from another restaurant is simply absent. Nothing is deleted: an archived
 * menu archives its sections and dishes in the same statement set, and every
 * multi-row write runs in one transaction here, so the service never holds a
 * manager.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type {
  MenuCreate,
  MenuDraft,
  MenuImportStatus,
  MenuItemWrite,
  MenuSectionWrite,
  MenuUpdate,
} from '@jeiger/contracts';
import type { DataSource, EntityManager } from 'typeorm';

export interface MenuRow {
  readonly id: string;
  readonly businessId: string;
  readonly name: string;
  readonly description: string | null;
  readonly currency: string;
  readonly position: number;
  readonly updatedAt: Date;
}

export interface MenuSectionRow {
  readonly id: string;
  readonly menuId: string;
  readonly businessId: string;
  readonly name: string;
  readonly description: string | null;
  readonly position: number;
}

export interface MenuItemRow {
  readonly id: string;
  readonly sectionId: string;
  readonly menuId: string;
  readonly businessId: string;
  readonly name: string;
  readonly description: string | null;
  readonly priceMinor: number | null;
  readonly dietary: readonly string[];
  readonly popular: boolean;
  readonly photoIds: readonly string[];
  readonly available: boolean;
  readonly position: number;
}

/** A business's active menus, whole. */
export interface MenuTree {
  readonly menus: readonly MenuRow[];
  readonly sections: readonly MenuSectionRow[];
  readonly items: readonly MenuItemRow[];
}

export interface MenuImportRow {
  readonly id: string;
  readonly businessId: string;
  readonly mediaId: string;
  readonly currency: string;
  readonly status: MenuImportStatus;
  readonly draft: MenuDraft;
  readonly unmatchedDietary: readonly string[];
  readonly appliedMenuId: string | null;
  readonly createdAt: Date;
}

/** How many of each a business holds, for the limits. */
export interface MenuCounts {
  readonly menus: number;
  readonly sectionsInMenu: number;
  readonly itemsInMenu: number;
}

interface MenuRecord {
  id: string;
  business_id: string;
  name: string;
  description: string | null;
  currency: string;
  position: number;
  updated_at: Date | string;
}

interface SectionRecord {
  id: string;
  menu_id: string;
  business_id: string;
  name: string;
  description: string | null;
  position: number;
}

interface ItemRecord {
  id: string;
  section_id: string;
  menu_id: string;
  business_id: string;
  name: string;
  description: string | null;
  price_minor: string | number | null;
  dietary: string[] | null;
  popular: boolean;
  photo_ids: string[] | null;
  available: boolean;
  position: number;
}

interface ImportRecord {
  id: string;
  business_id: string;
  media_id: string;
  currency: string;
  status: MenuImportStatus;
  draft: MenuDraft;
  unmatched_dietary: string[] | null;
  applied_menu_id: string | null;
  created_at: Date | string;
}

const MENU_COLUMNS = 'id, business_id, name, description, currency, position, updated_at';
const SECTION_COLUMNS = 'id, menu_id, business_id, name, description, position';
const ITEM_COLUMNS = `id, section_id, menu_id, business_id, name, description, price_minor,
  dietary, popular, photo_ids, available, position`;
const IMPORT_COLUMNS = `id, business_id, media_id, currency, status, draft, unmatched_dietary,
  applied_menu_id, created_at`;

const menuOf = (row: MenuRecord): MenuRow => ({
  id: row.id,
  businessId: row.business_id,
  name: row.name,
  description: row.description,
  currency: row.currency,
  position: row.position,
  updatedAt: new Date(row.updated_at),
});

const sectionOf = (row: SectionRecord): MenuSectionRow => ({
  id: row.id,
  menuId: row.menu_id,
  businessId: row.business_id,
  name: row.name,
  description: row.description,
  position: row.position,
});

const itemOf = (row: ItemRecord): MenuItemRow => ({
  id: row.id,
  sectionId: row.section_id,
  menuId: row.menu_id,
  businessId: row.business_id,
  name: row.name,
  description: row.description,
  priceMinor: row.price_minor === null ? null : Number(row.price_minor),
  dietary: [...(row.dietary ?? [])],
  popular: row.popular,
  photoIds: [...(row.photo_ids ?? [])],
  available: row.available,
  position: row.position,
});

const importOf = (row: ImportRecord): MenuImportRow => ({
  id: row.id,
  businessId: row.business_id,
  mediaId: row.media_id,
  currency: row.currency,
  status: row.status,
  draft: row.draft,
  unmatchedDietary: [...(row.unmatched_dietary ?? [])],
  appliedMenuId: row.applied_menu_id,
  createdAt: new Date(row.created_at),
});

@Injectable()
export class MenuStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /*
   * ------------------------------------------------------------------ reads
   */

  /** Every active menu, section and dish of one business, in display order. */
  async tree(businessId: string): Promise<MenuTree> {
    const [menus, sections, items] = await Promise.all([
      this.dataSource.query<MenuRecord[]>(
        `SELECT ${MENU_COLUMNS} FROM restaurant_menus
          WHERE business_id = $1 AND status = 'active'
          ORDER BY position, created_at, id`,
        [businessId],
      ),
      this.dataSource.query<SectionRecord[]>(
        `SELECT ${SECTION_COLUMNS} FROM restaurant_menu_sections
          WHERE business_id = $1 AND status = 'active'
          ORDER BY position, created_at, id`,
        [businessId],
      ),
      this.dataSource.query<ItemRecord[]>(
        `SELECT ${ITEM_COLUMNS} FROM restaurant_menu_items
          WHERE business_id = $1 AND status = 'active'
          ORDER BY position, created_at, id`,
        [businessId],
      ),
    ]);
    return {
      menus: menus.map(menuOf),
      sections: sections.map(sectionOf),
      items: items.map(itemOf),
    };
  }

  async findMenu(businessId: string, menuId: string): Promise<MenuRow | null> {
    const rows = await this.dataSource.query<MenuRecord[]>(
      `SELECT ${MENU_COLUMNS} FROM restaurant_menus
        WHERE business_id = $1 AND id = $2 AND status = 'active'`,
      [businessId, menuId],
    );
    return rows[0] === undefined ? null : menuOf(rows[0]);
  }

  async findSection(businessId: string, sectionId: string): Promise<MenuSectionRow | null> {
    const rows = await this.dataSource.query<SectionRecord[]>(
      `SELECT ${SECTION_COLUMNS} FROM restaurant_menu_sections
        WHERE business_id = $1 AND id = $2 AND status = 'active'`,
      [businessId, sectionId],
    );
    return rows[0] === undefined ? null : sectionOf(rows[0]);
  }

  async findItem(businessId: string, itemId: string): Promise<MenuItemRow | null> {
    const rows = await this.dataSource.query<ItemRecord[]>(
      `SELECT ${ITEM_COLUMNS} FROM restaurant_menu_items
        WHERE business_id = $1 AND id = $2 AND status = 'active'`,
      [businessId, itemId],
    );
    return rows[0] === undefined ? null : itemOf(rows[0]);
  }

  /** Active menus of the business, and active sections and dishes of `menuId` when given. */
  async counts(businessId: string, menuId: string | null): Promise<MenuCounts> {
    const rows = await this.dataSource.query<{ menus: string; sections: string; items: string }[]>(
      `SELECT
         (SELECT count(*) FROM restaurant_menus
           WHERE business_id = $1 AND status = 'active') AS menus,
         (SELECT count(*) FROM restaurant_menu_sections
           WHERE business_id = $1 AND menu_id = $2 AND status = 'active') AS sections,
         (SELECT count(*) FROM restaurant_menu_items
           WHERE business_id = $1 AND menu_id = $2 AND status = 'active') AS items`,
      [businessId, menuId],
    );
    const row = rows[0];
    return {
      menus: Number(row?.menus ?? 0),
      sectionsInMenu: Number(row?.sections ?? 0),
      itemsInMenu: Number(row?.items ?? 0),
    };
  }

  /*
   * ----------------------------------------------------------------- writes
   */

  async insertMenu(businessId: string, write: MenuCreate, actorId: string): Promise<MenuRow> {
    const rows = await this.dataSource.query<MenuRecord[]>(
      `INSERT INTO restaurant_menus (business_id, name, description, currency, position, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING ${MENU_COLUMNS}`,
      [businessId, write.name, write.description, write.currency, write.position, actorId],
    );
    return menuOf(rows[0] as MenuRecord);
  }

  async updateMenu(
    businessId: string,
    menuId: string,
    write: MenuUpdate,
    actorId: string,
  ): Promise<MenuRow | null> {
    const rows = await this.dataSource.query<MenuRecord[]>(
      `WITH changed AS (
         UPDATE restaurant_menus
            SET name = $3, description = $4, position = $5, updated_by = $6, updated_at = now()
          WHERE business_id = $1 AND id = $2 AND status = 'active'
         RETURNING ${MENU_COLUMNS})
       SELECT * FROM changed`,
      [businessId, menuId, write.name, write.description, write.position, actorId],
    );
    return rows[0] === undefined ? null : menuOf(rows[0]);
  }

  /** Archive a menu with its sections and dishes. `false` when there was no such active menu. */
  async archiveMenu(businessId: string, menuId: string, actorId: string): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const rows = await manager.query<{ id: string }[]>(
        `WITH changed AS (
           UPDATE restaurant_menus
              SET status = 'archived', updated_by = $3, updated_at = now()
            WHERE business_id = $1 AND id = $2 AND status = 'active'
           RETURNING id)
         SELECT * FROM changed`,
        [businessId, menuId, actorId],
      );
      if (rows.length === 0) return false;
      await manager.query(
        `UPDATE restaurant_menu_sections SET status = 'archived', updated_at = now()
          WHERE menu_id = $1 AND status = 'active'`,
        [menuId],
      );
      await manager.query(
        `UPDATE restaurant_menu_items SET status = 'archived', updated_at = now()
          WHERE menu_id = $1 AND status = 'active'`,
        [menuId],
      );
      return true;
    });
  }

  async insertSection(
    businessId: string,
    menuId: string,
    write: MenuSectionWrite,
  ): Promise<MenuSectionRow> {
    const rows = await this.dataSource.query<SectionRecord[]>(
      `INSERT INTO restaurant_menu_sections (menu_id, business_id, name, description, position)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING ${SECTION_COLUMNS}`,
      [menuId, businessId, write.name, write.description, write.position],
    );
    return sectionOf(rows[0] as SectionRecord);
  }

  async updateSection(
    businessId: string,
    sectionId: string,
    write: MenuSectionWrite,
  ): Promise<MenuSectionRow | null> {
    const rows = await this.dataSource.query<SectionRecord[]>(
      `WITH changed AS (
         UPDATE restaurant_menu_sections
            SET name = $3, description = $4, position = $5, updated_at = now()
          WHERE business_id = $1 AND id = $2 AND status = 'active'
         RETURNING ${SECTION_COLUMNS})
       SELECT * FROM changed`,
      [businessId, sectionId, write.name, write.description, write.position],
    );
    return rows[0] === undefined ? null : sectionOf(rows[0]);
  }

  async archiveSection(businessId: string, sectionId: string): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const rows = await manager.query<{ id: string }[]>(
        `WITH changed AS (
           UPDATE restaurant_menu_sections SET status = 'archived', updated_at = now()
            WHERE business_id = $1 AND id = $2 AND status = 'active'
           RETURNING id)
         SELECT * FROM changed`,
        [businessId, sectionId],
      );
      if (rows.length === 0) return false;
      await manager.query(
        `UPDATE restaurant_menu_items SET status = 'archived', updated_at = now()
          WHERE section_id = $1 AND status = 'active'`,
        [sectionId],
      );
      return true;
    });
  }

  async insertItem(section: MenuSectionRow, write: MenuItemWrite): Promise<MenuItemRow> {
    const rows = await this.dataSource.query<ItemRecord[]>(
      `INSERT INTO restaurant_menu_items
         (section_id, menu_id, business_id, name, description, price_minor, dietary, popular,
          photo_ids, available, position)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING ${ITEM_COLUMNS}`,
      [
        section.id,
        section.menuId,
        section.businessId,
        write.name,
        write.description,
        write.priceMinor,
        write.dietary,
        write.popular,
        write.photoIds,
        write.available,
        write.position,
      ],
    );
    return itemOf(rows[0] as ItemRecord);
  }

  async updateItem(
    businessId: string,
    itemId: string,
    write: MenuItemWrite,
  ): Promise<MenuItemRow | null> {
    const rows = await this.dataSource.query<ItemRecord[]>(
      `WITH changed AS (
         UPDATE restaurant_menu_items
            SET name = $3, description = $4, price_minor = $5, dietary = $6, popular = $7,
                photo_ids = $8, available = $9, position = $10, updated_at = now()
          WHERE business_id = $1 AND id = $2 AND status = 'active'
         RETURNING ${ITEM_COLUMNS})
       SELECT * FROM changed`,
      [
        businessId,
        itemId,
        write.name,
        write.description,
        write.priceMinor,
        write.dietary,
        write.popular,
        write.photoIds,
        write.available,
        write.position,
      ],
    );
    return rows[0] === undefined ? null : itemOf(rows[0]);
  }

  async archiveItem(businessId: string, itemId: string): Promise<boolean> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `WITH changed AS (
         UPDATE restaurant_menu_items SET status = 'archived', updated_at = now()
          WHERE business_id = $1 AND id = $2 AND status = 'active'
         RETURNING id)
       SELECT * FROM changed`,
      [businessId, itemId],
    );
    return rows.length > 0;
  }

  /*
   * ---------------------------------------------------------- Menu Vision
   */

  async insertImport(input: {
    businessId: string;
    mediaId: string;
    currency: string;
    draft: MenuDraft;
    unmatchedDietary: readonly string[];
    createdBy: string;
  }): Promise<MenuImportRow> {
    const rows = await this.dataSource.query<ImportRecord[]>(
      `INSERT INTO restaurant_menu_imports
         (business_id, media_id, currency, draft, unmatched_dietary, created_by)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6)
       RETURNING ${IMPORT_COLUMNS}`,
      [
        input.businessId,
        input.mediaId,
        input.currency,
        JSON.stringify(input.draft),
        input.unmatchedDietary,
        input.createdBy,
      ],
    );
    return importOf(rows[0] as ImportRecord);
  }

  async findImport(businessId: string, importId: string): Promise<MenuImportRow | null> {
    const rows = await this.dataSource.query<ImportRecord[]>(
      `SELECT ${IMPORT_COLUMNS} FROM restaurant_menu_imports WHERE business_id = $1 AND id = $2`,
      [businessId, importId],
    );
    return rows[0] === undefined ? null : importOf(rows[0]);
  }

  /** The open drafts, newest first — the menu manager's "waiting for review" list (P98b). */
  async openImports(businessId: string, limit: number): Promise<MenuImportRow[]> {
    const rows = await this.dataSource.query<ImportRecord[]>(
      `SELECT ${IMPORT_COLUMNS} FROM restaurant_menu_imports
        WHERE business_id = $1 AND status = 'draft'
        ORDER BY created_at DESC, id
        LIMIT $2`,
      [businessId, limit],
    );
    return rows.map(importOf);
  }

  /**
   * Write a reviewed draft as a new menu and mark the import applied — one
   * transaction, the import locked first, so two reviewers pressing Apply at
   * once make one menu. `null` when the import is not a draft any more.
   */
  async applyImport(
    businessId: string,
    importId: string,
    draft: MenuDraft,
    actorId: string,
  ): Promise<MenuImportRow | null> {
    return this.dataSource.transaction(async (manager) => {
      const locked = await manager.query<ImportRecord[]>(
        `SELECT ${IMPORT_COLUMNS} FROM restaurant_menu_imports
          WHERE business_id = $1 AND id = $2 FOR UPDATE`,
        [businessId, importId],
      );
      const current = locked[0];
      if (current === undefined || current.status !== 'draft') return null;
      const menuId = await this.insertTree(manager, businessId, current.currency, draft, actorId);
      const rows = await manager.query<ImportRecord[]>(
        `WITH changed AS (
           UPDATE restaurant_menu_imports
              SET status = 'applied', applied_menu_id = $2, draft = $3::jsonb, updated_at = now()
            WHERE id = $1
           RETURNING ${IMPORT_COLUMNS})
         SELECT * FROM changed`,
        [importId, menuId, JSON.stringify(draft)],
      );
      return importOf(rows[0] as ImportRecord);
    });
  }

  /** `null` when the import is not a draft any more. */
  async discardImport(businessId: string, importId: string): Promise<MenuImportRow | null> {
    const rows = await this.dataSource.query<ImportRecord[]>(
      `WITH changed AS (
         UPDATE restaurant_menu_imports SET status = 'discarded', updated_at = now()
          WHERE business_id = $1 AND id = $2 AND status = 'draft'
         RETURNING ${IMPORT_COLUMNS})
       SELECT * FROM changed`,
      [businessId, importId],
    );
    return rows[0] === undefined ? null : importOf(rows[0]);
  }

  /**
   * Erasure (`PRIV-*`): a menu and an import are the restaurant's and stay;
   * who last edited the one and who asked for the other are forgotten.
   */
  async forgetStaff(userId: string, manager: EntityManager): Promise<number> {
    const rows = await manager.query<{ n: string }[]>(
      `WITH menus AS (
         UPDATE restaurant_menus SET updated_by = NULL WHERE updated_by = $1 RETURNING id),
       imports AS (
         UPDATE restaurant_menu_imports SET created_by = NULL WHERE created_by = $1 RETURNING id)
       SELECT (SELECT count(*) FROM menus) + (SELECT count(*) FROM imports) AS n`,
      [userId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  private async insertTree(
    manager: EntityManager,
    businessId: string,
    currency: string,
    draft: MenuDraft,
    actorId: string,
  ): Promise<string> {
    const menus = await manager.query<{ id: string }[]>(
      `INSERT INTO restaurant_menus (business_id, name, description, currency, updated_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [businessId, draft.name, draft.description, currency, actorId],
    );
    const menuId = (menus[0] as { id: string }).id;
    // One statement per level, not one per row: a photographed menu can hold four
    // hundred dishes. `WITH ORDINALITY` numbers the sections, and the returned
    // position is what ties each dish back to the id its section was given.
    const sections = await manager.query<{ id: string; position: number }[]>(
      `INSERT INTO restaurant_menu_sections (menu_id, business_id, name, description, position)
       SELECT $1, $2, s.name, s.description, s.ord - 1
         FROM unnest($3::text[], $4::text[]) WITH ORDINALITY AS s(name, description, ord)
       RETURNING id, position`,
      [
        menuId,
        businessId,
        draft.sections.map((section) => section.name),
        draft.sections.map((section) => section.description),
      ],
    );
    const sectionIdAt = new Map(sections.map((row) => [row.position, row.id]));
    const items = draft.sections.flatMap((section, sectionIndex) =>
      section.items.map((item, itemIndex) => ({
        sectionId: sectionIdAt.get(sectionIndex),
        item,
        itemIndex,
      })),
    );
    if (items.length > 0) {
      await manager.query(
        `INSERT INTO restaurant_menu_items
           (section_id, menu_id, business_id, name, description, price_minor, dietary, position)
         SELECT i.section_id, $1, $2, i.name, i.description, i.price_minor,
                ARRAY(SELECT jsonb_array_elements_text(i.dietary)), i.position
           FROM unnest($3::uuid[], $4::text[], $5::text[], $6::bigint[], $7::jsonb[], $8::int[])
                AS i(section_id, name, description, price_minor, dietary, position)`,
        [
          menuId,
          businessId,
          items.map((entry) => entry.sectionId),
          items.map((entry) => entry.item.name),
          items.map((entry) => entry.item.description),
          items.map((entry) => entry.item.priceMinor),
          items.map((entry) => JSON.stringify(entry.item.dietary)),
          items.map((entry) => entry.itemIndex),
        ],
      );
    }
    return menuId;
  }
}
