/**
 * What `PAGE-1`'s rows do on an erasure and an export (`AUTH-6`; P82).
 *
 * **A post and an album are the business's, not the author's.** The
 * `business-data-rights` argument, applied one level down: a listing is a
 * directory entry rather than personal data about whoever claimed it, and the
 * same is true of what that listing published. A Marketing team member leaving
 * — or erasing their account — must not take a restaurant's opening-hours
 * notice and its portfolio of past work with them.
 *
 * So the personal half is **`created_by`**, and that is what is removed: the
 * rows survive with a null author, exactly as a listing survives unclaimed.
 * They are reported under `retained`, because "your name was detached from
 * eleven posts" is a different sentence from "eleven posts were deleted" and a
 * subject-access response has to be able to say the right one.
 *
 * A separate contributor from `business` rather than more branches inside it:
 * the registry is keyed by name, the receipt names each, and P50's rule is that
 * a module holding personal data registers `erase` and `exportFor` as one
 * interface so it cannot implement one and forget the other.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { PortfolioAlbumRow } from '../portfolio/portfolio.entities.js';
import { BusinessPostRow } from '../posts/business-post.entity.js';

/** What a subject-access response says about this module's page rows. */
export interface BusinessPageExportSection {
  readonly posts: { id: string; businessId: string; title: string; createdAt: string }[];
  readonly portfolioAlbums: { id: string; businessId: string; title: string; createdAt: string }[];
}

@Injectable()
export class BusinessPageDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'business_page',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const posts = await this.dataSource
      .getRepository(BusinessPostRow)
      .update({ createdBy: userId }, { createdBy: null });
    const albums = await this.dataSource
      .getRepository(PortfolioAlbumRow)
      .update({ createdBy: userId }, { createdBy: null });

    return {
      removed: {},
      retained: {
        business_posts: posts.affected ?? 0,
        portfolio_albums: albums.affected ?? 0,
      },
    };
  }

  private async exportFor(userId: string): Promise<BusinessPageExportSection> {
    const [posts, albums] = await Promise.all([
      this.dataSource.getRepository(BusinessPostRow).findBy({ createdBy: userId }),
      this.dataSource.getRepository(PortfolioAlbumRow).findBy({ createdBy: userId }),
    ]);

    return {
      posts: posts.map((row) => ({
        id: row.id,
        businessId: row.businessId,
        title: row.title,
        createdAt: row.createdAt.toISOString(),
      })),
      portfolioAlbums: albums.map((row) => ({
        id: row.id,
        businessId: row.businessId,
        title: row.title,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }
}
