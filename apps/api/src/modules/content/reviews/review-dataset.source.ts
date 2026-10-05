/**
 * `content`'s offer to the data licensing catalogue (TASK-106d · `MON-3`;
 * feature map §39 "Data licensing (reviews, …)"; ADR-165 §2).
 *
 * One fact per **published** review: who wrote it (read only to count people
 * and to ask their consent — data licensing never releases it), what kind of
 * thing was reviewed, the UTC month it was written and its rating. No text, no
 * reviewed id, no day: a cell is "business reviews rated 4 in 2026-09", and
 * the coarseness is the source's to choose, because the cell is the finest
 * thing a licensee can see.
 *
 * Which business, where, is not here: a location dimension needs the listing's
 * place, which is `business`'s, through a port that does not exist yet (PRD
 * §12 q1122). A removed or pending review is not a fact.
 *
 * The registry is `@Optional()`: a composition root without data licensing
 * (the indexer, `api-worker`) has no catalogue to contribute to.
 */

import { Injectable, Optional, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DatasetFact, DatasetSource } from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import {
  DatasetSourceRegistry,
  type DatasetFactPage,
} from '../../monetization/data-licensing/dataset-sources.registry.js';

export const REVIEW_RATINGS_SOURCE: DatasetSource = {
  key: 'content.reviews',
  title: 'Review ratings',
  description:
    'Published reviews by what was reviewed, the month they were written and their rating. ' +
    'No text and nothing reviewed is named.',
  subject: 'the author of a review',
  columns: [
    {
      name: 'reviewed',
      role: 'dimension',
      description: 'What kind of thing was reviewed: business, product, event or group.',
    },
    { name: 'month', role: 'dimension', description: 'The UTC month it was written, YYYY-MM.' },
    { name: 'rating', role: 'dimension', description: 'Its rating, on the platform’s scale.' },
    { name: 'reviews', role: 'measure', description: 'How many reviews.' },
  ],
};

@Injectable()
export class ReviewDatasetSource implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Optional() private readonly registry?: DatasetSourceRegistry,
  ) {}

  onModuleInit(): void {
    this.registry?.register({
      source: REVIEW_RATINGS_SOURCE,
      page: async (after, limit) => this.page(after, limit),
    });
  }

  async page(after: string | null, limit: number): Promise<DatasetFactPage> {
    const rows = await this.dataSource.query<
      { id: string; user_id: string; entity_type: string; month: string; rating: number }[]
    >(
      `SELECT id, user_id, entity_type, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month,
              rating
         FROM reviews
        WHERE status = 'published' AND ($1::uuid IS NULL OR id > $1)
        ORDER BY id
        LIMIT $2`,
      [after, limit],
    );
    const facts = rows.map((row): DatasetFact => ({
      subjectId: row.user_id,
      dims: { reviewed: row.entity_type, month: row.month, rating: String(row.rating) },
      measures: { reviews: 1 },
    }));
    return { facts, next: rows.length === limit ? (rows.at(-1)?.id ?? null) : null };
  }
}
