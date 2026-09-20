/**
 * `portfolio_albums` and `portfolio_items` — the only code that reads or writes
 * them (P82 · `PAGE-1`).
 *
 * The items are replaced whole rather than diffed: an album's photos are an
 * ordered list a person arranged, and "delete these three, insert these two,
 * renumber the rest" is three chances to leave a gap in `position` where one
 * `DELETE` and one `INSERT` inside the album's transaction leaves none. The
 * same argument `rankStandings` makes for replacing a board.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import type { PortfolioAlbumStatus } from '@jeiger/contracts';

import { PortfolioAlbumRow, PortfolioItemRow } from './portfolio.entities.js';

@Injectable()
export class PortfolioStore {
  constructor(
    @InjectRepository(PortfolioAlbumRow) private readonly albums: Repository<PortfolioAlbumRow>,
    @InjectRepository(PortfolioItemRow) private readonly items: Repository<PortfolioItemRow>,
    private readonly dataSource: DataSource,
  ) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  async insertAlbum(
    row: Partial<PortfolioAlbumRow>,
    manager?: EntityManager,
  ): Promise<PortfolioAlbumRow> {
    const repository = this.manager(manager).getRepository(PortfolioAlbumRow);
    return repository.save(repository.create(row));
  }

  findAlbum(id: string, manager?: EntityManager): Promise<PortfolioAlbumRow | null> {
    return this.manager(manager).getRepository(PortfolioAlbumRow).findOne({ where: { id } });
  }

  lockAlbum(id: string, manager: EntityManager): Promise<PortfolioAlbumRow | null> {
    return manager
      .getRepository(PortfolioAlbumRow)
      .findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
  }

  async updateAlbum(
    id: string,
    patch: Partial<PortfolioAlbumRow>,
    manager?: EntityManager,
  ): Promise<void> {
    await this.manager(manager).getRepository(PortfolioAlbumRow).update({ id }, patch);
  }

  /** This listing's albums in a given set of statuses, in its own order. */
  async listAlbums(
    businessId: string,
    statuses: readonly PortfolioAlbumStatus[],
  ): Promise<PortfolioAlbumRow[]> {
    return this.albums.find({
      where: { businessId, status: In([...statuses]) },
      order: { position: 'ASC', createdAt: 'ASC' },
    });
  }

  /** How many albums count against `business.portfolio_max_albums`. */
  countAlbums(businessId: string, manager?: EntityManager): Promise<number> {
    return this.manager(manager)
      .getRepository(PortfolioAlbumRow)
      .countBy({ businessId, status: In(['draft', 'published'] satisfies PortfolioAlbumStatus[]) });
  }

  /** Every item of these albums, in order — one query for a whole page. */
  async itemsFor(albumIds: readonly string[]): Promise<Map<string, PortfolioItemRow[]>> {
    if (albumIds.length === 0) return new Map();
    const rows = await this.items.find({
      where: { albumId: In([...albumIds]) },
      order: { position: 'ASC' },
    });
    const byAlbum = new Map<string, PortfolioItemRow[]>();
    for (const row of rows) {
      const list = byAlbum.get(row.albumId) ?? [];
      list.push(row);
      byAlbum.set(row.albumId, list);
    }
    return byAlbum;
  }

  /** Replace an album's photos whole, inside the album's own transaction. */
  async replaceItems(
    albumId: string,
    items: readonly Omit<Partial<PortfolioItemRow>, 'albumId'>[],
    manager: EntityManager,
  ): Promise<void> {
    const repository = manager.getRepository(PortfolioItemRow);
    await repository.delete({ albumId });
    if (items.length === 0) return;
    await repository.save(
      items.map((item, index) => repository.create({ ...item, albumId, position: index })),
    );
  }

  /** `AUTH-6`: an album carries its author's id and nothing else about them. */
  async detachAuthor(userId: string, manager: EntityManager): Promise<number> {
    const result = await manager
      .getRepository(PortfolioAlbumRow)
      .update({ createdBy: userId }, { createdBy: null });
    return result.affected ?? 0;
  }
}
