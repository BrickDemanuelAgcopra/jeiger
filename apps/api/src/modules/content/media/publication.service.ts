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
 * > **Everything is written to the private bucket. An item reaches the
 * > public bucket only once it is `approved` *and* its owner type is in
 * > `media.public_owner_types`.**
 *
 * TASK-117f makes publishing a **move** — the private copies are dropped —
 * but only once `media.publish_moves_variants` is on. Until then a published
 * item keeps both copies, as before, because a pod from before TASK-117f
 * unpublishes by deleting the public copies and reads only the private bucket
 * (the prod review of PR #93, B1). Every method here works whichever shape a
 * row is in: a copy fills only what is missing, and a read falls back to the
 * other bucket.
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
import type { BucketKind } from '../../../infra/storage/storage.types.js';
import { ConfigStore } from '../../config/config-store.service.js';
import type { MediaRow } from './entities/media.entity.js';
import { mediaPrefix } from './storage-keys.js';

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
   * Make sure every variant is in the public bucket.
   *
   * Under the *same* key, so the CDN URL is derivable from the stored key and
   * nothing keeps a second one in step. Only a variant the public bucket lacks
   * is copied, so an approval can be retried in any state a crash left: before
   * TASK-117f's move both copies exist, after it only the public one does.
   */
  async publish(row: MediaRow): Promise<void> {
    await this.fill(row, 'private', 'public');
  }

  /** Whether publishing drops the private copies (`media.publish_moves_variants`). */
  async movesVariants(): Promise<boolean> {
    return this.config.get('media.publish_moves_variants');
  }

  /** The second half of a move up, once the row says published. */
  async dropPrivateCopies(row: MediaRow): Promise<void> {
    for (const variant of Object.values(row.variants)) {
      await this.storage.deleteObject('private', variant.key);
    }
  }

  /**
   * Make sure every variant is in the private bucket, the first step of an
   * unpublish. Only a variant the private bucket lacks is copied back, so a
   * retry after a crash, or a row that was never moved, copies nothing. The
   * private copies are then what the moderation console shows and what an
   * appeal argues about.
   */
  async restorePrivateCopies(row: MediaRow): Promise<void> {
    await this.fill(row, 'public', 'private');
  }

  /** Copy each variant `to` lacks from `from`; a variant in neither is left to the caller's read. */
  private async fill(row: MediaRow, from: BucketKind, to: BucketKind): Promise<void> {
    const prefix = mediaPrefix(row.ownerType, row.ownerId, row.id);
    const keysIn = async (kind: BucketKind) =>
      new Set((await this.storage.listPrefix(kind, prefix)).map((o) => o.key));
    const [present, available] = [await keysIn(to), await keysIn(from)];
    for (const variant of Object.values(row.variants)) {
      if (present.has(variant.key) || !available.has(variant.key)) continue;
      await this.storage.copyObject(
        { kind: from, key: variant.key },
        { kind: to, key: variant.key },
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
   * The bucket the row's `published` names first, then the other: until
   * TASK-117f's move is on the private bucket holds every variant of every
   * item, and once it is a published item's are in the public one alone. A
   * read that fails in both throws the first bucket's error.
   *
   * The ceiling is the caller's and is enforced by `StorageService.getObject`,
   * which checks it against the chunks as well as the header.
   */
  async bytesOf(row: MediaRow, variant: MediaVariant, maxBytes: number): Promise<Buffer> {
    const [first, second] = row.published
      ? (['public', 'private'] as const)
      : (['private', 'public'] as const);
    try {
      return await this.storage.getObject(first, variant.key, maxBytes);
    } catch (error) {
      try {
        return await this.storage.getObject(second, variant.key, maxBytes);
      } catch {
        throw error;
      }
    }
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
