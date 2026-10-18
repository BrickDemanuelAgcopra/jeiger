/* oxlint-disable no-await-in-loop -- one row at a time, one object at a time:
   the sweep's whole job is a sequence of copies and deletes against one
   prefix, and the order is what makes an interrupted run safe to repeat. */
/**
 * TASK-117f's backfill: store each item once, small (`MED-1`).
 *
 * Rows written before TASK-117f keep the raw upload (`original.<ext>`) in the
 * private bucket, EXIF and GPS position included, and a published item keeps
 * its variants in **both** buckets. The upload path no longer does either;
 * this brings the rows already stored into the same shape:
 *
 *  1. **Drop the upload** once a derived variant can stand in for it
 *     (`evidenceKeyOf`): `original_key` is repointed first, then the
 *     `original.*` object is deleted. A video still waiting for its transcode
 *     has no variant yet and is left alone.
 *  2. **One copy per variant**, in the bucket `published` names. A copy in the
 *     other bucket is deleted once the named one is confirmed to hold the
 *     variant; a variant found only in the other bucket is copied home first.
 *     **A published item's private copies are kept** until
 *     `media.publish_moves_variants` is on, because a pod from before TASK-117f
 *     reads them and would delete the public ones on an unpublish (prod review
 *     of PR #93, B1). Dropping the upload is safe either way: no release ever
 *     read an image's upload after ingest.
 *
 * **Re-runnable**: a second run finds nothing to do and says so. **A dry run
 * writes nothing** and reports what a real one would remove.
 *
 * A move the service is making at the same moment (a moderator's decision)
 * could look like a duplicate to this sweep, so the row is re-read right
 * before each delete, and once more before `original_key` and the upload are
 * touched; a row whose `published` or `original_key` changed is skipped. The
 * runbook still says to run it while nobody is moderating.
 */

import type { BucketKind } from '../../../infra/storage/storage.types.js';
import type { StorageService } from '../../../infra/storage/storage.service.js';
import type { MediaRow } from './entities/media.entity.js';
import type { MediaStore } from './media.store.js';
import { evidenceKeyOf, mediaPrefix } from './storage-keys.js';

export interface StorageDietReport {
  readonly rows: number;
  /** Uploads deleted, and their bytes. */
  readonly originalsRemoved: number;
  readonly originalBytes: number;
  /** Rows whose `original_key` now names a variant. */
  readonly repointed: number;
  /** Second copies deleted from the bucket the row does not name, and their bytes. */
  readonly duplicatesRemoved: number;
  readonly duplicateBytes: number;
  /** Variants found only in the other bucket and copied home. */
  readonly restored: number;
  /** Variant keys found in neither bucket. Nothing is done about them. */
  readonly missing: readonly string[];
  /** Rows skipped because they changed under the sweep. */
  readonly skipped: readonly string[];
  /** Private copies of published variants kept because the move is off. */
  readonly keptForRollback: number;
}

export interface StorageDietDeps {
  readonly store: Pick<MediaStore, 'pageAfter' | 'byId' | 'setOriginalKey'>;
  readonly storage: Pick<StorageService, 'listPrefix' | 'copyObject' | 'deleteObject'>;
}

const PAGE = 200;

export class MediaStorageDiet {
  constructor(private readonly deps: StorageDietDeps) {}

  async run(options: {
    readonly write: boolean;
    /** `media.publish_moves_variants`, read once by the caller. */
    readonly movesVariants: boolean;
  }): Promise<StorageDietReport> {
    const totals = {
      rows: 0,
      originalsRemoved: 0,
      originalBytes: 0,
      repointed: 0,
      duplicatesRemoved: 0,
      duplicateBytes: 0,
      restored: 0,
      missing: [] as string[],
      skipped: [] as string[],
      keptForRollback: 0,
    };

    let after: string | null = null;
    for (;;) {
      const page = await this.deps.store.pageAfter(after, PAGE);
      for (const row of page) {
        totals.rows += 1;
        await this.sweep(row, options, totals);
      }
      if (page.length < PAGE) break;
      after = page.at(-1)?.id ?? null;
    }
    return totals;
  }

  private async sweep(
    row: MediaRow,
    { write, movesVariants }: { readonly write: boolean; readonly movesVariants: boolean },
    totals: {
      originalsRemoved: number;
      originalBytes: number;
      repointed: number;
      duplicatesRemoved: number;
      duplicateBytes: number;
      restored: number;
      missing: string[];
      skipped: string[];
      keptForRollback: number;
    },
  ): Promise<void> {
    // Taken once, before anything moves: what the sweep decided from.
    const published = row.published;
    const prefix = mediaPrefix(row.ownerType, row.ownerId, row.id);
    const listed = {
      private: await this.sizes('private', prefix),
      public: await this.sizes('public', prefix),
    };
    const home: BucketKind = published ? 'public' : 'private';
    const away: BucketKind = published ? 'private' : 'public';

    // 2 first, so the evidence variant is home before the upload goes.
    const variantKeys = new Set<string>();
    for (const variant of Object.values(row.variants)) {
      variantKeys.add(variant.key);
      const awaySize = listed[away].get(variant.key);
      if (!listed[home].has(variant.key)) {
        if (awaySize === undefined) {
          totals.missing.push(variant.key);
          continue;
        }
        if (write) {
          await this.deps.storage.copyObject(
            { kind: away, key: variant.key },
            { kind: home, key: variant.key },
            variant.contentType,
          );
        }
        listed[home].set(variant.key, awaySize);
        totals.restored += 1;
      }
      if (awaySize === undefined) continue;
      if (away === 'private' && !movesVariants) {
        totals.keptForRollback += 1;
        continue;
      }
      if (write) {
        if (!(await this.unchanged(row, published))) {
          totals.skipped.push(row.id);
          return;
        }
        await this.deps.storage.deleteObject(away, variant.key);
      }
      totals.duplicatesRemoved += 1;
      totals.duplicateBytes += awaySize;
    }

    // 1. The upload, once a variant that exists can stand in for it.
    const evidence = evidenceKeyOf(row.kind, row.variants);
    if (evidence === null || !listed[home].has(evidence)) return;
    const uploads = [...listed.private].filter(([key]) => !variantKeys.has(key) && isUpload(key));
    if (row.originalKey === evidence && uploads.length === 0) return;
    // Once per row, before either write (prod review of PR #93, nit 4).
    if (write && !(await this.unchanged(row, published))) {
      totals.skipped.push(row.id);
      return;
    }
    if (row.originalKey !== evidence) {
      if (write) await this.deps.store.setOriginalKey(row.id, evidence);
      totals.repointed += 1;
    }
    for (const [key, size] of uploads) {
      if (write) await this.deps.storage.deleteObject('private', key);
      totals.originalsRemoved += 1;
      totals.originalBytes += size;
    }
  }

  /** Whether the row still says what it said when the sweep listed it. */
  private async unchanged(row: MediaRow, published: boolean): Promise<boolean> {
    const current = await this.deps.store.byId(row.id);
    return (
      current !== null && current.published === published && current.originalKey === row.originalKey
    );
  }

  private async sizes(kind: BucketKind, prefix: string): Promise<Map<string, number>> {
    const objects = await this.deps.storage.listPrefix(kind, prefix);
    return new Map(objects.map((object) => [object.key, object.sizeBytes]));
  }
}

/** `…/<mediaId>/original.<ext>`, the shape `originalKey` writes. */
function isUpload(key: string): boolean {
  return /\/original\.[a-z0-9]+$/u.test(key);
}
