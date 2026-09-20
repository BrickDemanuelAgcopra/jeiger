/* oxlint-disable no-await-in-loop -- the reorder writes run one at a time on
 * purpose: they are inside one transaction, which is one connection, and
 * `Promise.all` over a single `EntityManager` interleaves statements on it. */
/**
 * The portfolio (P82 · `PAGE-1`; feature map §25 row 3; ADR-090 §4).
 *
 * > "Portfolio: albums, title, description, photos, before/after, cost,
 * > timeline, CTA, AI organization | View | Create | Category eligibility,
 * > limits, labels"
 *
 * Thin by design: the shape rules are `portfolioAlbumViolations` in
 * `@jeiger/contracts` — one function the write route, the console's form and
 * this service all ask — and everything here is locking, counting and writing.
 *
 * **Whether a business may have a portfolio at all is not asked here.** It is
 * `@Requires('portfolio')` on the route, which resolves the plan cell *and*
 * `TAX-4`'s category rule in one pipeline pass, with the listing's categories
 * put on the request by `@WithBusinessCategoryContext()`. A second check in
 * this service would be a rule with two homes.
 *
 * **The album cap is counted under the listing's advisory lock**, because "how
 * many albums does this business have" is a sum across rows and a row lock on
 * one album cannot protect a sum (the P44 rule).
 */

import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  portfolioAlbumViolations,
  type ConfigContext,
  type CustomCta,
  type FieldError,
  type PortfolioAlbumStatus,
  type PortfolioItemRole,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { BusinessService } from '../listing/business.service.js';
import { PortfolioAlbumRow, PortfolioItemRow } from './portfolio.entities.js';
import { PortfolioStore } from './portfolio.store.js';

/** One photo, as a write proposes it. */
export interface AlbumItemWrite {
  readonly mediaId: string;
  readonly role: PortfolioItemRole;
  readonly caption: string | null;
}

/** What a write proposes. */
export interface AlbumWrite {
  readonly title: string;
  readonly description: string | null;
  readonly costMinMinor: number | null;
  readonly costMaxMinor: number | null;
  readonly costCurrency: string | null;
  readonly timelineDays: number | null;
  readonly cta: CustomCta | null;
  readonly labels: readonly string[];
  readonly items: readonly AlbumItemWrite[];
  readonly publish: boolean;
}

/** A refusal carrying the fields that caused it, for the form to render in place. */
/** What the album editor needs and may not set. */
export interface PortfolioRulesView {
  readonly labels: readonly string[];
  readonly maxAlbums: number;
  readonly maxItemsPerAlbum: number;
  readonly currency: string;
}

export class AlbumRejectedError extends BadRequestException {
  constructor(readonly fieldErrors: readonly FieldError[]) {
    super({ message: 'That album cannot be saved as written.', fieldErrors });
  }
}

/** An album with its photos — what every read answers. */
export interface AlbumWithItems {
  readonly album: PortfolioAlbumRow;
  readonly items: readonly PortfolioItemRow[];
}

@Injectable()
export class PortfolioService {
  constructor(
    private readonly store: PortfolioStore,
    private readonly businesses: BusinessService,
    private readonly config: ConfigStore,
    private readonly dataSource: DataSource,
  ) {}

  /* ------------------------------------------------------------------ write */

  async create(businessId: string, write: AlbumWrite, actorId: string): Promise<AlbumWithItems> {
    const context = await this.contextFor(businessId);
    await this.assertWritable(write, context);
    const maxAlbums = await this.config.get('business.portfolio_max_albums', context);

    const albumId = await this.dataSource.transaction(async (manager) => {
      await this.lockListing(businessId, manager);
      if ((await this.store.countAlbums(businessId, manager)) >= maxAlbums) {
        throw new ConflictException({
          message: `This listing already holds ${String(maxAlbums)} albums.`,
          code: 'portfolio_max_albums',
        });
      }

      const album = await this.store.insertAlbum(
        {
          businessId,
          status: write.publish ? 'published' : 'draft',
          title: write.title,
          description: write.description,
          // `bigint` comes back as a string from the driver, so it goes in as
          // one: a number here and a string on the read would be two shapes for
          // the same column.
          costMinMinor: write.costMinMinor === null ? null : String(write.costMinMinor),
          costMaxMinor: write.costMaxMinor === null ? null : String(write.costMaxMinor),
          costCurrency: write.costCurrency,
          timelineDays: write.timelineDays,
          cta: write.cta,
          labels: [...write.labels],
          position: await this.store.countAlbums(businessId, manager),
          createdBy: actorId,
        },
        manager,
      );
      await this.store.replaceItems(album.id, this.itemRows(write.items), manager);
      return album.id;
    });

    return this.require(albumId);
  }

  async update(albumId: string, write: AlbumWrite): Promise<AlbumWithItems> {
    const existing = await this.store.findAlbum(albumId);
    if (existing === null) throw new NotFoundException('No such album.');
    const context = await this.contextFor(existing.businessId);
    await this.assertWritable(write, context);

    await this.dataSource.transaction(async (manager) => {
      const locked = await this.store.lockAlbum(albumId, manager);
      if (locked === null) throw new NotFoundException('No such album.');
      if (locked.status === 'removed') {
        throw new ConflictException({ message: 'That album was removed.', code: 'album_removed' });
      }

      await this.store.updateAlbum(
        albumId,
        {
          status: write.publish
            ? 'published'
            : locked.status === 'published'
              ? 'published'
              : 'draft',
          title: write.title,
          description: write.description,
          costMinMinor: write.costMinMinor === null ? null : String(write.costMinMinor),
          costMaxMinor: write.costMaxMinor === null ? null : String(write.costMaxMinor),
          costCurrency: write.costCurrency,
          timelineDays: write.timelineDays,
          cta: write.cta,
          labels: [...write.labels],
        },
        manager,
      );
      await this.store.replaceItems(albumId, this.itemRows(write.items), manager);
    });

    return this.require(albumId);
  }

  /**
   * Reorder a listing's albums.
   *
   * The whole order at once rather than one album's `position`, because a
   * position is only meaningful relative to its siblings and two concurrent
   * single-album moves would produce an order neither person chose.
   */
  async reorder(businessId: string, albumIds: readonly string[]): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await this.lockListing(businessId, manager);
      const albums = await this.store.listAlbums(businessId, ['draft', 'published']);
      const known = new Set(albums.map((album) => album.id));
      if (albumIds.length !== known.size || albumIds.some((id) => !known.has(id))) {
        throw new BadRequestException({
          message: 'Reordering needs every album of this listing, exactly once.',
          code: 'reorder_incomplete',
        });
      }
      for (const [index, id] of albumIds.entries()) {
        await this.store.updateAlbum(id, { position: index }, manager);
      }
    });
  }

  /**
   * Take an album down — by its author, or by Trust & Safety.
   *
   * The post's tombstone, for the same reason: the row survives so a case still
   * points at something. Idempotent, because the enforcement listener may see
   * the same `trust.action` twice.
   */
  async remove(albumId: string, reason: string | null, actorId: string | null): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const locked = await this.store.lockAlbum(albumId, manager);
      if (locked === null || locked.status === 'removed') return false;

      await this.store.updateAlbum(
        albumId,
        {
          status: 'removed',
          description: null,
          removalReason: reason,
          removedBy: actorId,
          removedAt: new Date(),
        },
        manager,
      );
      await this.store.replaceItems(albumId, [], manager);
      return true;
    });
  }

  /* ------------------------------------------------------------------ reads */

  async listFor(
    businessId: string,
    statuses: readonly PortfolioAlbumStatus[],
  ): Promise<readonly AlbumWithItems[]> {
    const albums = await this.store.listAlbums(businessId, statuses);
    const items = await this.store.itemsFor(albums.map((album) => album.id));
    return albums.map((album) => ({ album, items: items.get(album.id) ?? [] }));
  }

  async require(albumId: string): Promise<AlbumWithItems> {
    const album = await this.store.findAlbum(albumId);
    if (album === null) throw new NotFoundException('No such album.');
    const items = await this.store.itemsFor([albumId]);
    return { album, items: items.get(albumId) ?? [] };
  }

  /**
   * An album under another listing's id is the same 404 as one that never
   * existed — the reason `BusinessPostService.assertBelongsTo` exists: the
   * permission is scoped to `:businessId`, and a child route that never checks
   * the child belongs to the parent undoes that scope.
   */
  async assertBelongsTo(albumId: string, businessId: string): Promise<void> {
    const album = await this.store.findAlbum(albumId);
    if (album === null || album.businessId !== businessId) {
      throw new NotFoundException('No such album.');
    }
  }

  /* ----------------------------------------------------------------- helpers */

  private itemRows(items: readonly AlbumItemWrite[]): Partial<PortfolioItemRow>[] {
    return items.map((item) => ({
      mediaId: item.mediaId,
      role: item.role,
      caption: item.caption,
    }));
  }

  private async assertWritable(write: AlbumWrite, context: ConfigContext): Promise<void> {
    const [maxItems, labels] = await Promise.all([
      this.config.get('business.portfolio_max_items_per_album', context),
      this.config.get('business.portfolio_labels', context),
    ]);

    const errors = [
      ...portfolioAlbumViolations(
        {
          costMinMinor: write.costMinMinor,
          costMaxMinor: write.costMaxMinor,
          costCurrency: write.costCurrency,
          cta: write.cta,
          items: write.items,
        },
        { maxItems },
      ),
    ];

    // `business.portfolio_labels` ships empty, so on a fresh platform the only
    // legal write is no label at all — the `business.highlight_keys` posture.
    const unknown = write.labels.filter((label) => !labels.includes(label));
    if (unknown.length > 0) {
      errors.push({
        path: 'labels',
        code: 'label_not_catalogued',
        message:
          labels.length === 0
            ? 'No album labels have been defined yet.'
            : `Not a defined label: ${unknown.join(', ')}.`,
      });
    }

    if (errors.length > 0) throw new AlbumRejectedError(errors);
  }

  /**
   * The rules the dashboard's album editor explains and cannot edit (P82b).
   *
   * Four `config` rows resolved at this listing's region, in one place, so the
   * console never restates a number: the labels an administrator has defined
   * (empty on a fresh platform), the two bounds a write is refused against, and
   * the currency an unpriced cost box should be labelled in.
   */
  async rulesFor(businessId: string): Promise<PortfolioRulesView> {
    const context = await this.contextFor(businessId);
    const [labels, maxAlbums, maxItemsPerAlbum, currency] = await Promise.all([
      this.config.get('business.portfolio_labels', context),
      this.config.get('business.portfolio_max_albums', context),
      this.config.get('business.portfolio_max_items_per_album', context),
      this.config.get('locale.default_currency', context),
    ]);
    return { labels, maxAlbums, maxItemsPerAlbum, currency };
  }

  private async contextFor(businessId: string): Promise<ConfigContext> {
    const row = await this.businesses.getByIdOrSlug(businessId).catch(() => undefined);
    return row === undefined ? {} : this.businesses.configContext(row.locationId);
  }

  private async lockListing(businessId: string, manager: EntityManager): Promise<void> {
    await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `portfolio:${businessId}`,
    ]);
  }
}
