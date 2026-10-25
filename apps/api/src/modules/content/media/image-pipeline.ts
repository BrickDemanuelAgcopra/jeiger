/* oxlint-disable no-await-in-loop -- the ladder is encoded sequentially on
   purpose. Encoding is CPU-bound work inside libvips, and firing four widths ×
   two formats at once on a request thread is how one upload saturates every
   core the pod has. sharp has its own thread pool; the concurrency knob is
   `sharp.concurrency()`, not `Promise.all`. */
/**
 * Turn one uploaded image into the variants that are actually served.
 *
 * Nothing this produces is the file that was uploaded, and that is the point.
 * CLAUDE.md's media rules are four properties, and every one of them is here:
 *
 *  1. **`limitInputPixels`** — a decompression bomb is a small file that
 *     decodes to gigabytes. sharp refuses before allocating anything, and it
 *     refuses at `metadata()` as well as at encode, so the check below costs a
 *     header read rather than a decode.
 *  2. **A dimension cap** — `media.max_image_dimension` bounds what is *kept*,
 *     separately from `upload.max_image_pixels`, which bounds what may be
 *     *decoded*. A 100 MP panorama is decodable and is not something to store
 *     four copies of.
 *  3. **EXIF stripped** — by construction rather than by a pass that could be
 *     forgotten: sharp emits no metadata unless `withMetadata()` is called, and
 *     it is not called anywhere in this repository. `.rotate()` is what makes
 *     that safe to do — it bakes the Orientation tag into the pixels first, so
 *     dropping the tag does not turn every phone photo on its side.
 *  4. **Re-encoded** — to `media.image_formats`, which is what removes a
 *     polyglot's payload: the appended PHP in a valid-PNG-plus-script is not
 *     copied, because nothing is copied.
 *
 * Every variant is encoded from the *source* buffer rather than from the
 * previous rung, so a compression artefact at `thumb` is not baked into
 * `large`.
 */

import sharp, { type Metadata } from 'sharp';

import {
  dHashFromGreyscale,
  PERCEPTUAL_HASH_HEIGHT,
  PERCEPTUAL_HASH_WIDTH,
  type MediaVariantName,
  type MediaVariants,
} from '@jeiger/contracts';

import type { ImageFacts } from './media.types.js';

/** One rung of the ladder, as `media.image_variants` states it. */
export interface VariantSpec {
  readonly name: 'thumb' | 'small' | 'medium' | 'large';
  readonly width: number;
}

export type ImageFormat = 'webp' | 'avif';

export interface ImagePipelineOptions {
  readonly variants: readonly VariantSpec[];
  /** `webp`, `avif`, or both. */
  readonly formats: readonly ImageFormat[];
  readonly quality: number;
  /** `media.max_image_dimension` — the longest edge any output may have. */
  readonly maxDimension: number;
  /** `upload.max_image_pixels` — the decode ceiling. */
  readonly maxInputPixels: number;
}

/** One produced file, before it has a key or a bucket. */
export interface RenderedVariant {
  readonly name: MediaVariantName;
  readonly format: ImageFormat;
  readonly contentType: string;
  readonly body: Buffer;
  readonly width: number;
  readonly height: number;
}

export interface RenderedImage {
  readonly facts: ImageFacts;
  readonly variants: readonly RenderedVariant[];
}

export class ImageDecodeError extends Error {
  constructor(
    message: string,
    readonly kind: 'too_many_pixels' | 'too_many_frames' | 'undecodable',
  ) {
    super(message);
    this.name = 'ImageDecodeError';
  }
}

const CONTENT_TYPES: Readonly<Record<ImageFormat, string>> = {
  webp: 'image/webp',
  avif: 'image/avif',
};

/**
 * Read the header, and refuse a bomb before anything is decoded.
 *
 * Separated from {@link renderImage} because the refusal has to happen before
 * the caller has spent anything, and because "what shape is this?" is also what
 * the moderation subject and the `media` row need.
 */
export async function inspectImage(source: Buffer, maxInputPixels: number): Promise<ImageFacts> {
  let metadata: Metadata;
  try {
    metadata = await sharp(source, { limitInputPixels: maxInputPixels }).metadata();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // sharp says "Input image exceeds pixel limit" for the bomb case and
    // something else for a truncated or corrupt file. The two are different
    // answers to the client — 422 for a file we refuse, 415 for one we cannot
    // read — so they are distinguished here rather than collapsed.
    throw new ImageDecodeError(
      message,
      message.includes('pixel limit') ? 'too_many_pixels' : 'undecodable',
    );
  }

  const { width, height } = metadata;
  if (width === undefined || height === undefined || width <= 0 || height <= 0) {
    throw new ImageDecodeError('The image has no readable dimensions.', 'undecodable');
  }
  if (width * height > maxInputPixels) {
    // Belt and braces: `metadata()` enforces the limit for every format sharp
    // can measure from a header, but a format whose dimensions are only known
    // after a partial decode would reach here.
    throw new ImageDecodeError('Input image exceeds pixel limit', 'too_many_pixels');
  }

  return {
    width,
    height,
    hadMetadata: metadata.exif !== undefined || metadata.iptc !== undefined,
  };
}

/**
 * Produce every variant.
 *
 * A rung wider than the source is **clamped, not upscaled**: a 400px avatar
 * does not become a blurry 2048px "large". Two rungs that clamp to the same
 * width would be the same file twice, so the wider one is dropped — which is
 * why a small upload yields one or two variants rather than four identical
 * ones.
 */
export async function renderImage(
  source: Buffer,
  options: ImagePipelineOptions,
): Promise<RenderedImage> {
  const facts = await inspectImage(source, options.maxInputPixels);
  const ceiling = Math.min(Math.max(facts.width, facts.height), options.maxDimension);

  const rendered: RenderedVariant[] = [];
  const widthsProduced = new Set<number>();

  for (const spec of options.variants.toSorted((a, b) => a.width - b.width)) {
    const width = Math.min(spec.width, ceiling);
    if (widthsProduced.has(width)) continue;
    widthsProduced.add(width);

    for (const format of options.formats) {
      rendered.push(await encodeOne(source, options, spec.name, format, width));
    }
  }

  return { facts, variants: rendered };
}

/**
 * The perceptual hash of one image — P85a's `stolen_photo` signal (`MED-1`).
 *
 * `fit: 'fill'` rather than `inside` is the decision here. The hash has to
 * describe the same 9×8 grid whatever the source aspect ratio, or the same
 * photograph cropped from 4:3 to 16:9 would hash differently for a reason that
 * is not about the picture. Squashing is exactly what is wanted.
 *
 * `.greyscale()` before the resize so the averaging happens on luminance rather
 * than per channel, and `.rotate()` first for the reason every other path calls
 * it: a phone photograph whose Orientation tag has not been applied is the same
 * picture rotated, and must not be a different hash.
 *
 * Answers `null` rather than throwing when the image cannot be decoded. An
 * undecodable image is already refused upstream by `inspectImage`; reaching
 * here with one means something stranger, and losing one optional signal is not
 * a reason to fail an upload.
 */
export async function perceptualHash(
  source: Buffer,
  maxInputPixels: number,
): Promise<string | null> {
  try {
    const pixels = await sharp(source, { limitInputPixels: maxInputPixels })
      .rotate()
      .greyscale()
      .resize(PERCEPTUAL_HASH_WIDTH, PERCEPTUAL_HASH_HEIGHT, { fit: 'fill' })
      .raw()
      .toBuffer();
    return dHashFromGreyscale(Uint8Array.from(pixels));
  } catch {
    return null;
  }
}

/** TASK-172 · q1273: what an animated poster may cost. */
export interface PosterLimits {
  /** `media.max_animated_frames`. */
  readonly maxFrames: number;
  /** `media.max_animated_pixels` — frames × width × height, decoded. */
  readonly maxAnimatedPixels: number;
  /** The side of the animated variant; the stills follow the ladder. */
  readonly animatedSide: number;
}

/**
 * A `poster` upload (TASK-172 · `EVT-15`; PRD §12 q1273): **square**, and an
 * animation **kept** rather than flattened.
 *
 * - The still ladder as for any image, centre-cropped square from the first
 *   frame — what every surface shows, and the static first frame an animation
 *   falls back to under reduced motion.
 * - When the source has more than one frame, an `animated` variant: animated
 *   WebP, square, every frame and its delay, at `animatedSide`. sharp crops
 *   each frame (`fit: 'cover'` on an animated input works page by page).
 * - Over `maxFrames`, or over `maxAnimatedPixels` decoded, it is refused —
 *   `too_many_frames` / `too_many_pixels` — never silently shortened: a poster
 *   that quietly lost its second half is the bug q1273 records.
 *
 * The decode ceiling for the animated read is the animation cap, not
 * `maxInputPixels`: an animation's `height` is every frame stacked, so the
 * single-image ceiling would refuse ordinary GIFs, and `maxAnimatedPixels` is
 * exactly the budget meant for them.
 */
export async function renderPoster(
  source: Buffer,
  options: ImagePipelineOptions,
  limits: PosterLimits,
): Promise<RenderedImage> {
  const facts = await inspectImage(source, options.maxInputPixels);
  let frames = 1;
  try {
    const animated = await sharp(source, { animated: true, limitInputPixels: false }).metadata();
    frames = animated.pages ?? 1;
    if (frames > 1) {
      if (frames > limits.maxFrames) {
        throw new ImageDecodeError(
          `The animation has ${frames} frames; at most ${limits.maxFrames} are kept.`,
          'too_many_frames',
        );
      }
      const frameHeight = animated.pageHeight ?? facts.height;
      if ((animated.width ?? facts.width) * frameHeight * frames > limits.maxAnimatedPixels) {
        throw new ImageDecodeError('Input image exceeds pixel limit', 'too_many_pixels');
      }
    }
  } catch (error) {
    if (error instanceof ImageDecodeError) throw error;
    throw new ImageDecodeError(
      error instanceof Error ? error.message : String(error),
      'undecodable',
    );
  }

  const side = Math.min(facts.width, facts.height, options.maxDimension);
  const rendered: RenderedVariant[] = [];
  const sidesProduced = new Set<number>();
  for (const spec of options.variants.toSorted((a, b) => a.width - b.width)) {
    const width = Math.min(spec.width, side);
    if (sidesProduced.has(width)) continue;
    sidesProduced.add(width);
    for (const format of options.formats) {
      rendered.push(await encodeSquare(source, options, spec.name, format, width));
    }
  }

  if (frames > 1) {
    const animatedSide = Math.min(limits.animatedSide, side);
    const { data, info } = await sharp(source, {
      animated: true,
      limitInputPixels: limits.maxAnimatedPixels,
    })
      .resize(animatedSide, animatedSide, { fit: 'cover' })
      .webp({ quality: options.quality })
      .toBuffer({ resolveWithObject: true });
    rendered.push({
      name: 'animated',
      format: 'webp',
      contentType: CONTENT_TYPES.webp,
      body: data,
      width: info.width,
      height: info.pageHeight ?? info.height,
    });
  }

  return { facts, variants: rendered };
}

/** One square still, from the first frame. */
async function encodeSquare(
  source: Buffer,
  options: ImagePipelineOptions,
  name: VariantSpec['name'],
  format: ImageFormat,
  side: number,
): Promise<RenderedVariant> {
  const { data, info } = await sharp(source, { limitInputPixels: options.maxInputPixels })
    .rotate()
    .resize(side, side, { fit: 'cover', withoutEnlargement: true })
    .toFormat(format, { quality: options.quality })
    .toBuffer({ resolveWithObject: true });
  return {
    name,
    format,
    contentType: CONTENT_TYPES[format],
    body: data,
    width: info.width,
    height: info.height,
  };
}

async function encodeOne(
  source: Buffer,
  options: ImagePipelineOptions,
  name: VariantSpec['name'],
  format: ImageFormat,
  width: number,
): Promise<RenderedVariant> {
  const { data, info } = await sharp(source, { limitInputPixels: options.maxInputPixels })
    // Bakes the EXIF Orientation tag into the pixels, so dropping the tag on
    // the next line does not rotate every phone photo.
    .rotate()
    .resize({ width, height: options.maxDimension, fit: 'inside', withoutEnlargement: true })
    .toFormat(format, { quality: options.quality })
    .toBuffer({ resolveWithObject: true });

  return {
    name,
    format,
    contentType: CONTENT_TYPES[format],
    body: data,
    width: info.width,
    height: info.height,
  };
}

/**
 * The `variants_json` entry set, given each rendered file's storage key.
 *
 * With two formats configured the ladder writes `thumb.webp` *and*
 * `thumb.avif`, but `variants_json` is keyed by name — so the **first** format
 * in `media.image_formats` wins the entry. The other file is still in storage
 * and still deleted with the item; a CDN that negotiates on `Accept` can reach
 * it by swapping the extension, and a client that does not gets the format the
 * operator listed first.
 */
export function variantsRecord(
  entries: readonly { readonly variant: RenderedVariant; readonly key: string }[],
): MediaVariants {
  const record: MediaVariants = {};
  for (const { variant, key } of entries) {
    if (record[variant.name] !== undefined) continue;
    record[variant.name] = {
      name: variant.name,
      key,
      contentType: variant.contentType,
      bytes: variant.body.length,
      width: variant.width,
      height: variant.height,
    };
  }
  return record;
}
