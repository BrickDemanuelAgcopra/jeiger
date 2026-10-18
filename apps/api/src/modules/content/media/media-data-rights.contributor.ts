/* oxlint-disable no-await-in-loop -- see the comment on the sweep below: a
   burst of parallel deletes against one storage prefix is how an erasure whose
   deadline is a legal one becomes a rate-limit error. */
/**
 * What the media pipeline erases and exports for one person (`AUTH-6`).
 *
 * Media is the first contributor whose erasure has to reach **object storage**,
 * and that is the whole reason this file is more than a `DELETE`. A `media` row
 * names five or six objects in `variants_json` plus the original; deleting the
 * row without them leaves a person's photos in a bucket with nothing left that
 * knows they are there. So the sweep goes objects first, row second — the order
 * `MediaService.remove` uses, and for the same reason.
 *
 * **Three things are erased, and the third is not obvious:**
 *
 *  1. The person's own profile album (`owner_type = 'profile'`, `owner_id` =
 *     the user).
 *  2. Anything they uploaded elsewhere — a photo on a business page they
 *     manage. `uploaded_by` is a personal identifier and is not nullable, so
 *     the row cannot be kept anonymously.
 *  3. The reports they filed. A report carries `reporter_id`; leaving it would
 *     leave a record of who complained about what.
 *
 * The `media_reports` *about* their media go with the media, by the same sweep.
 *
 * Idempotent throughout: a redelivered erasure finds nothing and succeeds,
 * which is what `ErasureService`'s retry needs.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import type { MediaRow } from './entities/media.entity.js';
import { MediaStore } from './media.store.js';
import { MediaPublicationService } from './publication.service.js';

@Injectable()
export class MediaDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly store: MediaStore,
    private readonly publication: MediaPublicationService,
    private readonly registry: DataRightsRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'media',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const rows = new Map<string, MediaRow>();
    for (const row of await this.store.ownedByUser(userId)) rows.set(row.id, row);
    for (const row of await this.store.byUploader(userId)) rows.set(row.id, row);

    let objects = 0;
    for (const row of rows.values()) {
      objects += objectKeysOf(row).length;
      // Sequentially: a burst of deletes against one prefix is how an erasure
      // becomes a rate-limit error, and this job's deadline is a legal one.
      await this.publication.deleteObjects(row);
      await this.store.deleteReportsFor(row.id);
      await this.store.deleteRow(row.id);
      // Again once the row is gone: an unpublish racing the first sweep may
      // have copied a variant back (`MediaService.deleteRowAndObjects`).
      await this.publication.deleteObjects(row);
    }

    const reportsFiled = await this.store.deleteReportsBy(userId);
    return {
      removed: { media: rows.size, media_reports: reportsFiled, objects },
    };
  }

  /**
   * What the export carries.
   *
   * Metadata, not the files. A subject-access export is a JSON document
   * (`ExportService`); embedding half a gigabyte of photos in it would make it
   * undeliverable, and the person already has the pictures. Each item names its
   * object keys so the same export can be joined against a bucket listing if
   * anyone ever needs to.
   */
  private async exportFor(userId: string): Promise<unknown> {
    const uploaded = await this.store.byUploader(userId);
    const reports = await this.store.reportsBy(userId);

    return {
      uploaded: uploaded.map((row) => ({
        id: row.id,
        ownerType: row.ownerType,
        ownerId: row.ownerId,
        kind: row.kind,
        status: row.status,
        caption: row.caption,
        label: row.label,
        byteSize: row.byteSize,
        objectKeys: objectKeysOf(row),
        createdAt: row.createdAt.toISOString(),
      })),
      reportsFiled: reports.map((report) => ({
        mediaId: report.mediaId,
        reason: report.reason,
        detail: report.detail,
        createdAt: report.createdAt.toISOString(),
      })),
    };
  }
}

/**
 * Every object one row names, once each. An image's `original_key` is its
 * widest variant since TASK-117f, so the two lists overlap.
 */
function objectKeysOf(row: MediaRow): string[] {
  return [...new Set([row.originalKey, ...Object.values(row.variants).map((v) => v.key)])];
}
