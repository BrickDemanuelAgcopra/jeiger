/**
 * What kind of file is this, really?
 *
 * CLAUDE.md is unambiguous: "validate **magic bytes** (never extension/MIME
 * header)". Both of the things a client tells us about a file are attacker-
 * controlled — `filename` is a string in a multipart header and `Content-Type`
 * is another — so neither appears anywhere in this file. The only input is the
 * first few kilobytes of the bytes themselves.
 *
 * Two consequences worth stating, because they look like bugs otherwise:
 *
 *  - **A file `file-type` cannot identify is rejected.** That is not a
 *    limitation, it is the rule: SVG and PHP are both text and neither has a
 *    signature, and "we could not tell what this is" must not resolve to "let
 *    it through". An SVG is a script container, which is why an image upload
 *    that accepted one would be stored XSS the moment the public bucket is
 *    served through a CDN.
 *  - **A polyglot passes this check and is stopped later.** A valid PNG with
 *    PHP appended *is* a PNG by every signature test there is. What removes it
 *    is that nothing this module stores for serving is the uploaded file:
 *    every image is re-encoded (`image-pipeline.ts`) and every video is
 *    transcoded, so the trailing bytes are simply not in the output.
 */

import { open } from 'node:fs/promises';

import { fileTypeFromBuffer } from 'file-type';

import { MAGIC_BYTE_SAMPLE_SIZE } from './media.constants.js';
import type { SniffedType } from './media.types.js';

/** Why an upload was refused. Mapped to a status code by the controller. */
export type UploadRejection =
  | { readonly reason: 'unidentifiable' }
  | { readonly reason: 'type_not_allowed'; readonly mime: string }
  | { readonly reason: 'too_large'; readonly bytes: number; readonly limit: number };

export class UploadRejectedError extends Error {
  constructor(readonly rejection: UploadRejection) {
    super(describe(rejection));
    this.name = 'UploadRejectedError';
  }
}

function describe(rejection: UploadRejection): string {
  switch (rejection.reason) {
    case 'unidentifiable':
      return 'The uploaded file is not a recognised image, video or audio file. Its contents, not its name or declared type, are what was checked.';
    case 'type_not_allowed':
      return `Files of type "${rejection.mime}" are not accepted.`;
    case 'too_large':
      return `The file is ${rejection.bytes} bytes; the limit is ${rejection.limit}.`;
  }
}

/** Reads only the leading bytes — enough for every `file-type` detector. */
export async function readMagicBytes(filePath: string): Promise<Buffer> {
  const handle = await open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(MAGIC_BYTE_SAMPLE_SIZE);
    const { bytesRead } = await handle.read(buffer, 0, MAGIC_BYTE_SAMPLE_SIZE, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export interface AllowedTypes {
  readonly images: readonly string[];
  readonly videos: readonly string[];
}

/**
 * Identify a file and decide whether it is allowed.
 *
 * The allow-lists are `upload.allowed_image_mime_types` and
 * `upload.allowed_video_mime_types` — config rows, so an administrator can add
 * a format without a deploy, and so the platform cannot end up with the list in
 * two places. The *kind* (`image` / `video`) is derived from which list matched
 * rather than from the MIME's prefix, because that is the list the operator
 * actually curated.
 */
export async function sniffAllowedType(
  sample: Buffer,
  allowed: AllowedTypes,
): Promise<SniffedType> {
  const detected = await fileTypeFromBuffer(sample);
  if (!detected) throw new UploadRejectedError({ reason: 'unidentifiable' });

  if (allowed.images.includes(detected.mime)) {
    return { mime: detected.mime, ext: detected.ext, kind: 'image' };
  }
  if (allowed.videos.includes(detected.mime)) {
    return { mime: detected.mime, ext: detected.ext, kind: 'video' };
  }
  throw new UploadRejectedError({ reason: 'type_not_allowed', mime: detected.mime });
}

/**
 * P71 · `SOC-2`: a voice-note upload, checked against
 * `upload.allowed_audio_mime_types` **alone**. The route asked for audio; the
 * bytes must be one of the formats a recorder writes, some of which sniff as a
 * video container — which is safe because the transcode keeps only the audio
 * stream, and nothing uploaded is ever served.
 */
export async function sniffAllowedAudio(
  sample: Buffer,
  allowed: readonly string[],
): Promise<SniffedType> {
  const detected = await fileTypeFromBuffer(sample);
  if (!detected) throw new UploadRejectedError({ reason: 'unidentifiable' });
  if (allowed.includes(detected.mime)) {
    return { mime: detected.mime, ext: detected.ext, kind: 'audio' };
  }
  throw new UploadRejectedError({ reason: 'type_not_allowed', mime: detected.mime });
}

/** The config size limit for whichever kind the bytes turned out to be. */
export function assertWithinSizeLimit(bytes: number, limit: number): void {
  if (bytes > limit) throw new UploadRejectedError({ reason: 'too_large', bytes, limit });
}
