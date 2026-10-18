/* oxlint-disable no-await-in-loop -- every loop here walks one item's four to
   six variants against object storage, and each is sequential on purpose: a
   burst of parallel copies or deletes against one prefix is how a busy pod
   turns an approval into a rate-limit error, and a sweep that fans out loses
   the ordering that makes a partial failure diagnosable. */
/**
 * Where a media object lives, and how a client is given it.
 *
 * The whole public/private distinction is in this file, and it is one rule:
 *
 * > **Everything is written to the private bucket. An item is moved to the
 * > public bucket only once it is `approved` *and* its owner type is in
 * > `media.public_owner_types`.**
 *
 * Moved, not copied (TASK-117f): a published item's variants live in the
 * public bucket alone, and an unpublish moves them back. `published` on the
 * row says which bucket holds them, and every reader here follows it.
 *
 * Written that way round rather than "write public things to the public
 * bucket", because the moderation pipeline runs *after* the variants exist. An
 * item that is public from the moment it is encoded is an unapproved photo
 * behind a CDN path, and the path is derivable from the media id — so it would
 * not even need guessing, only sharing.
 *
 * Delivery follows from where the bytes are: a published variant gets a CDN
 * URL; everything else gets a signed URL bounded by `media.signed_url_ttl_seconds`
 * and, above that, by `MAX_SIGNED_URL_TTL_SECONDS` in `StorageService` — a
 * signed URL is a bearer token for the object, and the difference between
 * convenient and leaked-in-a-screenshot is the expiry.
 */

import { Injectable, Logger } from '@nestjs/common';
import type {
  MediaOwnerType,
  MediaVariant,
  MediaVariantLink,
  MediaVariants,
} from '@jeiger/contracts';

import { StorageService } from '../../../infra/storage/storage.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import type { MediaRow } from './entities/media.entity.js';

@Injectable()
export class MediaPublicationService {
  private readonly logger = new Logger(MediaPublicationService.name);

  constructor(
    private readonly storage: StorageService,
    private readonly config: ConfigStore,
  ) {}

  /** Whether an approved item of this owner type is served from the CDN. */
  async isPublicOwnerType(ownerType: MediaOwnerType): Promise<boolean> {
    const publicTypes = await this.config.get('media.public_owner_types');
    return publicTypes.includes(ownerType);
  }

  /**
   * Copy every variant into the public bucket, the first half of a move.
   *
   * Under the *same* key, so the CDN URL is derivable from the stored key and
   * nothing keeps a second one in step. Idempotent — a copy over an identical
   * object is a no-op with a cost — which is what lets an approval be retried.
   * A row already marked published has dropped its private copies, so there is
   * nothing to copy and nothing is.
   */
  async publish(row: MediaRow): Promise<void> {
    if (row.published) return;
    for (const variant of Object.values(row.variants)) {
      await this.storage.copyObject(
        { kind: 'private', key: variant.key },
        { kind: 'public', key: variant.key },
        variant.contentType,
      );
    }
  }

  /** The second half of a move up, once the row says published. */
  async dropPrivateCopies(row: MediaRow): Promise<void> {
    for (const variant of Object.values(row.variants)) {
      await this.storage.deleteObject('private', variant.key);
    }
  }

  /**
   * Copy every variant back into the private bucket, the first half of an
   * unpublish. A rejection after an approval runs it, and the private copies
   * are then what the moderation console shows and what an appeal argues
   * about.
   */
  async restorePrivateCopies(row: MediaRow): Promise<void> {
    for (const variant of Object.values(row.variants)) {
      await this.storage.copyObject(
        { kind: 'public', key: variant.key },
        { kind: 'private', key: variant.key },
        variant.contentType,
      );
    }
  }

  /**
   * Remove every variant from the public bucket, once the row says private.
   *
   * What makes "published" a reversible state rather than a one-way door.
   */
  async unpublish(row: MediaRow): Promise<void> {
    for (const variant of Object.values(row.variants)) {
      await this.storage.deleteObject('public', variant.key);
    }
  }

  /**
   * Every object belonging to one item, in both buckets.
   *
   * The original is included, which is the difference between a deletion and an
   * unpublish: "Deletion propagates to storage" (P17 prompt) means the evidence
   * goes too, because a user who deleted a photo has not consented to us
   * keeping the file.
   *
   * Failures are logged and the sweep continues. A row whose objects are half
   * deleted is a leak of storage cost; a row that survives because one delete
   * 500'd is a photo the user believes is gone.
   *
   * Both buckets whatever `published` says: a move interrupted part-way can
   * leave a copy in the bucket the row does not name, and an erasure must not
   * depend on every move having finished.
   */
  async deleteObjects(row: MediaRow): Promise<void> {
    const keys = new Set(Object.values(row.variants).map((variant) => variant.key));
    keys.add(row.originalKey);

    for (const key of keys) {
      await this.deleteQuietly('private', key);
      await this.deleteQuietly('public', key);
    }
  }

  private async deleteQuietly(bucket: 'private' | 'public', key: string): Promise<void> {
    try {
      await this.storage.deleteObject(bucket, key);
    } catch (error) {
      this.logger.error(
        `Could not delete ${bucket}/${key}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * One variant's bytes (P84c, for `MEDIA_PIXELS`).
   *
   * From the bucket the row's `published` names, since publishing moves the
   * variants (TASK-117f). Before then this always read the private bucket;
   * that would now fail for every published photo.
   *
   * The ceiling is the caller's and is enforced by `StorageService.getObject`,
   * which checks it against the chunks as well as the header.
   */
  async bytesOf(row: MediaRow, variant: MediaVariant, maxBytes: number): Promise<Buffer> {
    return this.storage.getObject(row.published ? 'public' : 'private', variant.key, maxBytes);
  }

  /**
   * Turn stored variants into something a client can fetch.
   *
   * Exactly one of `url` / `signedUrl` is set per variant, and which one is the
   * publication state — a client renders whichever it was given and constructs
   * neither.
   */
  async linksFor(row: MediaRow): Promise<Record<string, MediaVariantLink>> {
    if (row.published) {
      return Object.fromEntries(
        Object.entries(row.variants as MediaVariants).map(([name, variant]) => [
          name,
          { ...(variant as MediaVariant), url: this.storage.publicUrl(variant.key) },
        ]),
      );
    }

    const ttl = await this.config.get('media.signed_url_ttl_seconds');
    const expiresAt = new Date(Date.now() + ttl * 1_000).toISOString();

    const entries = await Promise.all(
      Object.entries(row.variants as MediaVariants).map(async ([name, variant]) => {
        const signedUrl = await this.storage.signedGetUrl('private', variant.key, ttl);
        return [name, { ...(variant as MediaVariant), signedUrl, expiresAt }] as const;
      }),
    );
    return Object.fromEntries(entries);
  }
}
