/**
 * The media rows the fixture products point at (`MED-1`).
 *
 * P41 · TASK-041a.
 *
 * ## Why this is a contributor and not four lines in the business fixture
 *
 * `media` is this module's table. The business contributor writes
 * `products.images` — which holds media *ids* — and stops there, because a module
 * that inserted rows into `media` would be reading and writing another module's
 * schema, which is the thing CLAUDE.md forbids in as many words. The ids are
 * derived (`staging-seed.ids.ts`), so neither contributor needs the other's
 * surrogate keys; they need only agree on the derivation, and they agree by
 * sharing it.
 *
 * ## `approved` **and** `published`, and why both matter
 *
 * `ProductFeedSource.candidates` requires a product to be `active` on a
 * `published` business with at least one image — and then the card is **dropped
 * at hydration** unless the media row is `approved` *and* `published`, because
 * `MasonryImage` requires a public CDN URL and will not serve a short-TTL signed
 * one into a feed a client may cache. `seed-load-fixture.ts` records the same
 * trap: a fixture whose media rows are merely `approved` produces a feed with
 * correct latencies and half-empty pages, "which is a worse result than a failure
 * because it looks fine".
 *
 * ## The bytes do not exist, and that is the honest limit of this fixture
 *
 * These rows describe objects in the private bucket that were never uploaded.
 * Every *database* consumer works — the feed counts the product, the card
 * hydrates, the variant map resolves, the admin console lists the asset — and the
 * image itself 404s at the CDN, which PRD §12 question 197 already records as
 * true of all public media in every environment ("`CDN_BASE_URL` names a host
 * nothing serves"). Uploading real bytes would mean committing binaries to the
 * repository or fetching them from the internet inside a release hook; neither is
 * worth it while there is no CDN to serve them from.
 */

import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';

import { StagingSeedRegistry } from '../../../infra/staging-seed/staging-seed.registry.js';
import type { StagingSeedLedger } from '../../../infra/staging-seed/staging-seed.ledger.js';
import type {
  StagingSeedContributor,
  StagingSeedOutcome,
} from '../../../infra/staging-seed/staging-seed.types.js';
import {
  SEED_MEDIA_UPLOADER_KIND,
  SEED_PRODUCT_MEDIA_KIND,
} from '../../business/staging-seed.contributor.js';

/**
 * The variant ladder `StorageService.publicUrl` and `MasonryImage` expect.
 *
 * The same four sizes and the same aspect ratio as the load fixture, so a card
 * rendered from either looks the same and a layout bug cannot be blamed on the
 * fixture.
 */
const VARIANTS = [
  ['thumb', 320, 400],
  ['small', 640, 800],
  ['medium', 1024, 1280],
  ['large', 2048, 2560],
] as const;

function variantsJson(mediaId: string): string {
  return JSON.stringify(
    Object.fromEntries(
      VARIANTS.map(([name, width, height]) => [
        name,
        {
          name,
          key: `staging-seed/product/${mediaId}/${name}.webp`,
          contentType: 'image/webp',
          bytes: width * height,
          width,
          height,
        },
      ]),
    ),
  );
}

@Injectable()
export class MediaStagingSeedContributor implements OnModuleInit, StagingSeedContributor {
  private readonly logger = new Logger(MediaStagingSeedContributor.name);

  readonly name = 'content.media';
  /** Immediately after `business` (70): until this runs, every card is dropped. */
  readonly order = 80;
  readonly needs = [SEED_PRODUCT_MEDIA_KIND, SEED_MEDIA_UPLOADER_KIND];

  constructor(
    private readonly registry: StagingSeedRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async seed(ledger: StagingSeedLedger): Promise<StagingSeedOutcome> {
    const productIds = ledger.keysOf(SEED_PRODUCT_MEDIA_KIND);
    if (productIds.length === 0) return { written: { media: 0 } };

    const values: unknown[] = [];
    const tuples = productIds.map((productId) => {
      const mediaId = ledger.get(SEED_PRODUCT_MEDIA_KIND, productId);
      const base = values.length;
      values.push(
        mediaId,
        productId,
        variantsJson(mediaId),
        `staging-seed/product/${mediaId}/original.webp`,
        `staging-seed-${mediaId}`,
        ledger.get(SEED_MEDIA_UPLOADER_KIND, mediaId),
      );
      const p = (offset: number): string => `$${String(base + offset)}`;
      return (
        `(${p(1)}, 'product', ${p(2)}, 'image', 'approved', ${p(3)}::jsonb, ${p(4)}, ` +
        `'image/webp', ${p(5)}, 5242880, 2048, 2560, true, ${p(6)})`
      );
    });

    /*
     * `DO UPDATE` on `status` and `published` only.
     *
     * The point of a rerun is to repair exactly the two columns the feed checks.
     * Rewriting `variants_json` would undo a transcode if one ever ran against
     * these rows, and `uploaded_by` is left as first written: the column is NOT
     * NULL and carries no foreign key to `users` (see `CreateMediaTables`), so
     * the listing's owner is the honest value and re-attributing it on a rerun
     * would change provenance for no reason.
     */
    const rows: unknown[] = await this.dataSource.query(
      `INSERT INTO media (id, owner_type, owner_id, kind, status, variants_json, original_key,
                          original_mime, content_hash, byte_size, width, height, published,
                          uploaded_by)
            VALUES ${tuples.join(', ')}
       ON CONFLICT (id) DO UPDATE SET status = 'approved', published = true
         RETURNING (xmax = 0) AS created`,
      values,
    );

    const created = rows.filter((row) => (row as { created?: boolean }).created === true).length;

    this.logger.log(
      `staging seed: ${String(created)} media row(s) inserted, ${String(rows.length - created)} repaired`,
    );
    return {
      written: { media: created },
      deferred: {
        'media objects':
          'no bytes were uploaded — these rows describe objects that do not exist in the bucket, ' +
          'so every database consumer works and the image itself 404s (PRD §12 q197)',
      },
    };
  }
}
