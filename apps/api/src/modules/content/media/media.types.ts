/**
 * The narrow ports this module depends on.
 *
 * The same arrangement `infra` uses throughout (CLAUDE.md, Data layer): a
 * service depends on the few methods it calls rather than on a driver's whole
 * surface, so a unit test supplies a small fake instead of a container. Here
 * that matters more than usual — the alternatives are ffmpeg, a 500 MB upload
 * and an S3 bucket.
 */

import type { MediaKind, MediaOwnerType, MediaStatus, ModerationSignal } from '@jeiger/contracts';

import type { BucketKind } from '../../../infra/storage/storage.types.js';

/** The `StorageService` methods this module uses, and no others. */
export interface MediaObjectStore {
  putObject(
    kind: BucketKind,
    key: string,
    body: Buffer | string,
    contentType: string,
  ): Promise<void>;
  copyObject(
    from: { kind: BucketKind; key: string },
    to: { kind: BucketKind; key: string },
    contentType?: string,
  ): Promise<void>;
  deleteObject(kind: BucketKind, key: string): Promise<void>;
  getObjectToFile(kind: BucketKind, key: string, destinationPath: string): Promise<number>;
  signedGetUrl(kind: BucketKind, key: string, expiresInSeconds?: number): Promise<string>;
  publicUrl(key: string): string;
}

/**
 * What a magic-byte sniff concluded about a file on disk.
 *
 * `mime` is the type the *bytes* are. The request's `Content-Type` and the
 * file's extension are never consulted and are not represented here, which is
 * the point: MED-1's rule is that they are not evidence.
 */
export interface SniffedType {
  readonly mime: string;
  readonly ext: string;
  readonly kind: MediaKind;
}

/** One decoded image, before any variant is produced. */
export interface ImageFacts {
  readonly width: number;
  readonly height: number;
  /** True where the source carried EXIF/ICC/IPTC. Recorded, then discarded. */
  readonly hadMetadata: boolean;
}

/** What `ffprobe` reported. Only the fields a decision is made on. */
export interface VideoFacts {
  readonly durationSeconds: number;
  readonly width: number;
  readonly height: number;
  readonly videoCodec: string | null;
  readonly audioCodec: string | null;
}

/** Reads a video's shape without decoding it. */
export interface VideoProbePort {
  probe(filePath: string): Promise<VideoFacts>;
}

export interface TranscodeRequest {
  readonly inputPath: string;
  readonly outputPath: string;
  readonly posterPath: string;
  readonly maxHeight: number;
  readonly maxBitrateKbps: number;
  readonly posterSecond: number;
}

export interface TranscodeResult {
  readonly mp4: { readonly bytes: number; readonly width: number; readonly height: number };
  readonly poster: { readonly bytes: number; readonly width: number; readonly height: number };
}

/** Produces the MP4 and the poster frame. Implemented by ffmpeg; faked in tests. */
export interface VideoTranscoderPort {
  transcode(request: TranscodeRequest): Promise<TranscodeResult>;
}

/** P71 · `SOC-2`: what a voice note is, read without decoding it. */
export interface AudioFacts {
  readonly durationSeconds: number;
  readonly audioCodec: string | null;
}

export interface AudioProbePort {
  probe(filePath: string): Promise<AudioFacts>;
}

export interface AudioTranscodeRequest {
  readonly inputPath: string;
  readonly outputPath: string;
  readonly bitrateKbps: number;
}

/** Produces the one AAC file a voice note is served as. */
export interface AudioTranscoderPort {
  transcode(request: AudioTranscodeRequest): Promise<{ readonly bytes: number }>;
}

/**
 * What the moderation pipeline is shown.
 *
 * Deliberately *not* the entity: a pipeline decides from the content and its
 * shape, and handing it a row would invite it to decide from the uploader's
 * account age or their plan — which is a product rule nobody has written and
 * which would make the same photo acceptable from one person and not another.
 */
export interface ModerationSubject {
  readonly mediaId: string;
  readonly ownerType: MediaOwnerType;
  readonly ownerId: string;
  readonly kind: MediaKind;
  /** sha-256 of the uploaded bytes — how a re-upload of rejected content is seen. */
  readonly contentHash: string;
  readonly byteSize: number;
  /** `0` for audio, which has no pixels. */
  readonly width: number;
  readonly height: number;
  readonly durationSeconds: number | null;
  /** The sniffed type, so a pipeline can reason about the container. */
  readonly mime: string;
  /** Reads the private original. P85's detectors need the pixels; P17 does not. */
  readonly readOriginal: () => Promise<Buffer>;
}

export interface ModerationOutcome {
  readonly status: MediaStatus;
  readonly signals: readonly ModerationSignal[];
}

/**
 * The seam P85 fills with AI detectors (`MED-1`: Private Detector, weapon, QR
 * and celebrity detection, food classification).
 *
 * One method, because a pipeline is one decision. Bound to
 * `RulesOnlyModerationPass` until P85 rebinds the `MODERATION_PIPELINE` token,
 * which is the whole reason it is a token rather than a class.
 */
export interface ModerationPipeline {
  /** Names the implementation, and is written into `moderation_json.pipeline`. */
  readonly name: string;
  run(subject: ModerationSubject): Promise<ModerationOutcome>;
}
