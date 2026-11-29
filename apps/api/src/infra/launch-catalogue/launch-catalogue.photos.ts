/**
 * The launch catalogue's photos, checked before anything is written (TASK-117a).
 *
 * `check` runs this alone, with no database, so the owner can check a folder of
 * generated photos on their own machine. `seed` runs it again first and refuses
 * the whole run on any failure: a catalogue half-written because photo 31 was
 * missing is a site with listings that have no pictures.
 *
 * The limits are the upload pipeline's own shipped defaults (`MediaService`):
 * `upload.max_image_bytes` 10 MB, `media.max_image_dimension` 4096 px, and a
 * format `upload.allowed_image_mime_types` accepts. The pipeline re-checks every
 * one of them; this only makes the refusal early and readable.
 */

import { stat } from 'node:fs/promises';
import { join } from 'node:path';

import sharp, { type Metadata } from 'sharp';

import {
  LAUNCH_MERCHANTS,
  MERCHANT_PHOTOS,
  merchantPhotoPath,
  productPhotoPath,
  type LaunchMerchant,
  type PhotoRatio,
} from './launch-catalogue.data.js';

/** Extensions tried, in order, for each photo. */
export const PHOTO_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp'] as const;

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_SIDE = 4096;
/** Below this the `medium` rung (1280) is upscaled-from-nothing and the card looks soft. */
const MIN_SHORT_SIDE = 640;
/** How far a photo's shape may be from the prompt's before it is mentioned. */
const RATIO_TOLERANCE = 0.06;
const FORMATS = new Set(['png', 'jpeg', 'webp']);

export interface ExpectedPhoto {
  /** Relative to the photos folder, without extension. */
  readonly path: string;
  readonly ratio: PhotoRatio;
}

export interface FoundPhoto extends ExpectedPhoto {
  readonly file: string;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
}

export interface PhotoCheck {
  readonly found: readonly FoundPhoto[];
  /** Anything that stops a seed. */
  readonly problems: readonly string[];
  /** Worth a look, never a refusal: a photo a little wider than its prompt. */
  readonly notes: readonly string[];
}

/** The 48 photos the catalogue needs, in the order the seed uploads them. */
export function expectedPhotos(
  merchants: readonly LaunchMerchant[] = LAUNCH_MERCHANTS,
): ExpectedPhoto[] {
  const photos: ExpectedPhoto[] = [];
  for (const merchant of merchants) {
    for (const photo of MERCHANT_PHOTOS) {
      photos.push({
        path: merchantPhotoPath(merchant, photo),
        ratio: photo === 'storefront' ? '3:2' : '4:3',
      });
    }
    for (const product of merchant.products) {
      photos.push({ path: productPhotoPath(merchant, product), ratio: product.ratio });
    }
  }
  return photos;
}

function ratioValue(ratio: PhotoRatio): number {
  const [width, height] = ratio.split(':').map(Number);
  return (width ?? 1) / (height ?? 1);
}

async function sizeOf(file: string): Promise<number | null> {
  try {
    const info = await stat(file);
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
}

export async function checkPhotos(
  folder: string,
  merchants: readonly LaunchMerchant[] = LAUNCH_MERCHANTS,
): Promise<PhotoCheck> {
  const found: FoundPhoto[] = [];
  const problems: string[] = [];
  const notes: string[] = [];

  for (const photo of expectedPhotos(merchants)) {
    let file: string | null = null;
    let bytes = 0;
    for (const extension of PHOTO_EXTENSIONS) {
      const candidate = join(folder, `${photo.path}.${extension}`);
      // oxlint-disable-next-line no-await-in-loop -- the first extension that exists wins.
      const size = await sizeOf(candidate);
      if (size !== null) {
        file = candidate;
        bytes = size;
        break;
      }
    }
    if (file === null) {
      problems.push(`${photo.path}: missing (tried .${PHOTO_EXTENSIONS.join(', .')})`);
      continue;
    }
    if (bytes > MAX_BYTES) {
      problems.push(`${photo.path}: ${(bytes / 1024 / 1024).toFixed(1)} MB, over the 10 MB limit`);
      continue;
    }

    let metadata: Metadata;
    try {
      // oxlint-disable-next-line no-await-in-loop -- one photo at a time keeps memory flat.
      metadata = await sharp(file).metadata();
    } catch {
      problems.push(`${photo.path}: not a readable image`);
      continue;
    }
    const { format, width, height } = metadata;
    if (
      format === undefined ||
      !FORMATS.has(format) ||
      width === undefined ||
      height === undefined
    ) {
      problems.push(`${photo.path}: format ${String(format)} is not PNG, JPEG or WebP`);
      continue;
    }
    if (Math.max(width, height) > MAX_SIDE) {
      problems.push(
        `${photo.path}: ${String(width)}×${String(height)}, a side is over ${String(MAX_SIDE)} px`,
      );
      continue;
    }
    if (Math.min(width, height) < MIN_SHORT_SIDE) {
      problems.push(
        `${photo.path}: ${String(width)}×${String(height)}, the short side is under ${String(MIN_SHORT_SIDE)} px`,
      );
      continue;
    }

    const wanted = ratioValue(photo.ratio);
    if (Math.abs(width / height - wanted) / wanted > RATIO_TOLERANCE) {
      notes.push(
        `${photo.path}: ${String(width)}×${String(height)} is not ${photo.ratio}; it will show at its own shape`,
      );
    }
    found.push({ ...photo, file, width, height, bytes });
  }

  return { found, problems, notes };
}
