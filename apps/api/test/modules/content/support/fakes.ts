/**
 * In-memory stand-ins for everything the media pipeline touches that is not a
 * pure function: object storage, the row store, the owner registry, the queue,
 * the event bus and the two ffmpeg ports.
 *
 * Each implements the *narrow port* the service depends on (`media.types.ts`)
 * rather than the real class's whole surface, which is why a test of "a
 * disguised .php is rejected" needs no S3, no PostgreSQL and no ffmpeg — and
 * why it can assert the thing that actually matters, which is that **nothing
 * was written anywhere**.
 */

import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

import type { MediaKind, MediaOwnerType, MediaStatus, MediaVariants } from '@jeiger/contracts';

import type { BucketKind } from '../../../../src/infra/storage/storage.types.js';
import type { MediaRow } from '../../../../src/modules/content/media/entities/media.entity.js';
import {
  MediaNotFoundError,
  type NewMedia,
} from '../../../../src/modules/content/media/media.store.js';
import type {
  AudioFacts,
  AudioProbePort,
  AudioTranscodeRequest,
  AudioTranscoderPort,
  TranscodeRequest,
  TranscodeResult,
  VideoFacts,
  VideoProbePort,
  VideoTranscoderPort,
} from '../../../../src/modules/content/media/media.types.js';

/** Every object either bucket holds, keyed `<bucket>:<key>`. */
export class FakeStorage {
  readonly objects = new Map<string, { body: Buffer; contentType: string }>();
  readonly signed: { key: string; ttl: number | undefined }[] = [];

  async putObject(
    kind: BucketKind,
    key: string,
    body: Buffer | string,
    contentType: string,
  ): Promise<void> {
    this.objects.set(`${kind}:${key}`, {
      body: typeof body === 'string' ? Buffer.from(body) : body,
      contentType,
    });
  }

  /** The streaming write. The fake reads the file, so assertions see real bytes. */
  async putObjectFromFile(
    kind: BucketKind,
    key: string,
    filePath: string,
    contentType: string,
  ): Promise<void> {
    this.objects.set(`${kind}:${key}`, { body: await readFile(filePath), contentType });
  }

  async copyObject(
    from: { kind: BucketKind; key: string },
    to: { kind: BucketKind; key: string },
    contentType?: string,
  ): Promise<void> {
    const source = this.objects.get(`${from.kind}:${from.key}`);
    if (!source) throw new Error(`No object ${from.kind}:${from.key} to copy.`);
    this.objects.set(`${to.kind}:${to.key}`, {
      body: source.body,
      contentType: contentType ?? source.contentType,
    });
  }

  async deleteObject(kind: BucketKind, key: string): Promise<void> {
    this.objects.delete(`${kind}:${key}`);
  }

  async getObjectToFile(kind: BucketKind, key: string, destination: string): Promise<number> {
    const object = this.objects.get(`${kind}:${key}`);
    if (!object) throw new Error(`No object ${kind}:${key}.`);
    await writeFile(destination, object.body);
    return object.body.length;
  }

  async getObject(kind: BucketKind, key: string, maxBytes: number): Promise<Buffer> {
    const object = this.objects.get(`${kind}:${key}`);
    if (!object) throw new Error(`No object ${kind}:${key}.`);
    if (object.body.length > maxBytes) throw new Error(`Object "${key}" is too large.`);
    return object.body;
  }

  async signedGetUrl(kind: BucketKind, key: string, ttl?: number): Promise<string> {
    this.signed.push({ key, ttl });
    return `https://private.example/${key}?X-Amz-Expires=${String(ttl ?? 0)}`;
  }

  publicUrl(key: string): string {
    return `https://cdn.example/${key}`;
  }

  async listPrefix(
    kind: BucketKind,
    prefix: string,
  ): Promise<{ key: string; sizeBytes: number; lastModified: Date | null }[]> {
    return this.keysIn(kind)
      .filter((key) => key.startsWith(prefix))
      .map((key) => ({
        key,
        sizeBytes: this.objects.get(`${kind}:${key}`)?.body.length ?? 0,
        lastModified: null,
      }));
  }

  keysIn(kind: BucketKind): string[] {
    return [...this.objects.keys()]
      .filter((entry) => entry.startsWith(`${kind}:`))
      .map((entry) => entry.slice(kind.length + 1))
      .toSorted();
  }
}

/** The `MediaStore` surface the services use, over an array of rows. */
export class FakeMediaStore {
  readonly rows: MediaRow[] = [];
  readonly reports: {
    mediaId: string;
    reporterId: string;
    reason: string;
    detail?: string | null;
    createdAt: Date;
  }[] = [];

  async byId(id: string): Promise<MediaRow | null> {
    return this.rows.find((row) => row.id === id) ?? null;
  }

  async require(id: string): Promise<MediaRow> {
    const row = await this.byId(id);
    if (!row) throw new MediaNotFoundError(id);
    return row;
  }

  async insertAtEnd(input: NewMedia): Promise<MediaRow> {
    const position = this.rows.filter(
      (row) => row.ownerType === input.ownerType && row.ownerId === input.ownerId,
    ).length;
    const row = {
      ...input,
      position,
      viewCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as MediaRow;
    this.rows.push(row);
    return row;
  }

  async countFor(ownerType: MediaOwnerType, ownerId: string, kind: MediaKind): Promise<number> {
    return this.rows.filter(
      (row) =>
        row.ownerType === ownerType &&
        row.ownerId === ownerId &&
        row.kind === kind &&
        row.status !== 'rejected',
    ).length;
  }

  async gallery(filter: {
    ownerType: MediaOwnerType;
    ownerId: string;
    status?: MediaStatus;
    limit: number;
  }): Promise<MediaRow[]> {
    return this.rows
      .filter(
        (row) =>
          row.ownerType === filter.ownerType &&
          row.ownerId === filter.ownerId &&
          (filter.status === undefined || row.status === filter.status),
      )
      .toSorted((a, b) => a.position - b.position)
      .slice(0, filter.limit);
  }

  async popular(
    ownerType: MediaOwnerType,
    ownerId: string,
    since: Date,
    limit: number,
  ): Promise<MediaRow[]> {
    return this.rows
      .filter(
        (row) =>
          row.ownerType === ownerType &&
          row.ownerId === ownerId &&
          row.status === 'approved' &&
          row.createdAt >= since,
      )
      .toSorted((a, b) => b.viewCount - a.viewCount)
      .slice(0, limit);
  }

  async queue(status: MediaStatus, limit: number, offset: number): Promise<[MediaRow[], number]> {
    const matching = this.rows.filter((row) => row.status === status);
    return [matching.slice(offset, offset + limit), matching.length];
  }

  async reorder(
    ownerType: MediaOwnerType,
    ownerId: string,
    orderedIds: readonly string[],
  ): Promise<void> {
    for (const [index, id] of orderedIds.entries()) {
      const row = this.rows.find(
        (candidate) =>
          candidate.id === id && candidate.ownerType === ownerType && candidate.ownerId === ownerId,
      );
      if (row) row.position = index;
    }
  }

  async applyDecision(
    mediaId: string,
    status: MediaStatus,
    moderation: MediaRow['moderation'],
  ): Promise<void> {
    const row = await this.require(mediaId);
    row.status = status;
    row.moderation = moderation;
  }

  async applyTranscode(
    mediaId: string,
    input: {
      variants: MediaVariants;
      status: MediaStatus;
      moderation: MediaRow['moderation'];
      width: number;
      height: number;
      durationSeconds: number;
      originalKey: string;
    },
  ): Promise<void> {
    Object.assign(await this.require(mediaId), input);
  }

  async setOriginalKey(mediaId: string, originalKey: string): Promise<void> {
    (await this.require(mediaId)).originalKey = originalKey;
  }

  async pageAfter(afterId: string | null, limit: number): Promise<MediaRow[]> {
    return this.rows
      .filter((row) => afterId === null || row.id > afterId)
      .toSorted((left, right) => (left.id < right.id ? -1 : 1))
      .slice(0, limit);
  }

  async markPublished(mediaId: string, published: boolean): Promise<void> {
    (await this.require(mediaId)).published = published;
  }

  async updateDetails(mediaId: string, changes: Partial<MediaRow>): Promise<void> {
    Object.assign(await this.require(mediaId), changes);
  }

  async recordView(mediaId: string): Promise<void> {
    (await this.require(mediaId)).viewCount += 1;
  }

  async deleteRow(mediaId: string): Promise<void> {
    const index = this.rows.findIndex((row) => row.id === mediaId);
    if (index >= 0) this.rows.splice(index, 1);
  }

  async hasRejected(contentHash: string): Promise<boolean> {
    return this.rows.some((row) => row.contentHash === contentHash && row.status === 'rejected');
  }

  async recordReport(input: {
    mediaId: string;
    reporterId: string;
    reason: string;
  }): Promise<unknown> {
    const existing = this.reports.find(
      (report) => report.mediaId === input.mediaId && report.reporterId === input.reporterId,
    );
    if (existing) {
      existing.reason = input.reason;
      return existing;
    }
    const record = { detail: null, createdAt: new Date(), ...input };
    this.reports.push(record);
    return record;
  }

  async countReports(mediaId: string): Promise<number> {
    return this.reports.filter((report) => report.mediaId === mediaId).length;
  }

  async deleteReportsFor(mediaId: string): Promise<void> {
    for (let index = this.reports.length - 1; index >= 0; index -= 1) {
      if (this.reports[index]?.mediaId === mediaId) this.reports.splice(index, 1);
    }
  }

  async deleteReportsBy(userId: string): Promise<number> {
    const before = this.reports.length;
    for (let index = this.reports.length - 1; index >= 0; index -= 1) {
      if (this.reports[index]?.reporterId === userId) this.reports.splice(index, 1);
    }
    return before - this.reports.length;
  }

  async byUploader(userId: string): Promise<MediaRow[]> {
    return this.rows.filter((row) => row.uploadedBy === userId);
  }

  async ownedByUser(userId: string): Promise<MediaRow[]> {
    return this.rows.filter((row) => row.ownerType === 'profile' && row.ownerId === userId);
  }

  async reportsBy(userId: string): Promise<unknown[]> {
    return this.reports.filter((report) => report.reporterId === userId);
  }
}

/** Records what was enqueued, so the transcode job can be asserted. */
export class FakeQueue {
  readonly jobs: { queue: string; name: string; data: unknown; idempotencyKey?: string }[] = [];

  async add(
    queue: string,
    name: string,
    data: unknown,
    options?: { idempotencyKey?: string },
  ): Promise<unknown> {
    this.jobs.push({ queue, name, data, ...options });
    return { id: randomUUID() };
  }
}

/** Records published events without a Redis stream. */
export class FakeEventBus {
  readonly published: { name: string; payload: unknown }[] = [];

  async publish(input: { name: string; payload?: unknown }): Promise<unknown> {
    this.published.push({ name: input.name, payload: input.payload });
    return { envelope: {}, streamId: '0-0' };
  }
}

/** ffprobe, without ffprobe. */
export class FakeProbe implements VideoProbePort {
  constructor(private readonly facts: VideoFacts) {}

  async probe(): Promise<VideoFacts> {
    return this.facts;
  }
}

/** P71: ffprobe for a voice note, answering fixed facts. */
export class FakeAudioProbe implements AudioProbePort {
  constructor(public facts: AudioFacts = { durationSeconds: 6.4, audioCodec: 'opus' }) {}

  async probe(): Promise<AudioFacts> {
    return this.facts;
  }
}

/** P71: the voice-note re-encode, without ffmpeg. */
export class FakeAudioTranscoder implements AudioTranscoderPort {
  readonly requests: AudioTranscodeRequest[] = [];

  async transcode(request: AudioTranscodeRequest): Promise<{ readonly bytes: number }> {
    this.requests.push(request);
    await writeFile(request.outputPath, Buffer.from('fake-aac-bytes'));
    return { bytes: 14 };
  }
}

/** ffmpeg, without ffmpeg: writes plausible bytes at the two output paths. */
export class FakeTranscoder implements VideoTranscoderPort {
  readonly requests: TranscodeRequest[] = [];

  async transcode(request: TranscodeRequest): Promise<TranscodeResult> {
    this.requests.push(request);
    await writeFile(request.outputPath, Buffer.from('fake-mp4-bytes'));
    await writeFile(request.posterPath, Buffer.from('fake-poster-bytes'));
    return {
      mp4: { bytes: 14, width: 640, height: 360 },
      poster: { bytes: 17, width: 640, height: 360 },
    };
  }
}
