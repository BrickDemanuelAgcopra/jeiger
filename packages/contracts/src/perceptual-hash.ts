/**
 * A difference hash (dHash) over a greyscale thumbnail — `MED-1`'s stolen-photo
 * signal (P85 · TASK-085a; feature map §17, §31).
 *
 * ## Why this exists at all
 *
 * `rules-only.pass.ts` has named its own gap since P17: the sha-256 content
 * hash catches a re-upload of the *exact bytes*, and
 *
 * > "does not survive a re-encode, which is the honest limit of a hash and is
 * > exactly what P85's perceptual detectors are for."
 *
 * A dHash does survive one. Re-encoding, recompressing, resizing and changing
 * container all leave the 8×8 brightness *gradient* alone, so the same
 * photograph uploaded by a second account is recognisable even though not one
 * byte matches.
 *
 * ## Why a leaf module with no imports
 *
 * P84c's lesson: `packages/contracts`' barrel evaluates in import order, and a
 * leaf that reaches sideways drags unrelated modules into it. This file imports
 * nothing — not even zod — so it can be used from the image pipeline, from a
 * store query and from a test without pulling the index in behind it.
 *
 * ## The hash is a hex string, not a number
 *
 * Sixty-four bits is wider than a JavaScript `number` can hold exactly and
 * `bigint` does not survive `JSON.stringify`. A hex string is the same sixteen
 * characters everywhere — in Postgres (`text`, btree-indexed for the equality
 * lookup the detector actually does), on the wire and in a test fixture — and
 * costs nothing, because the only operation the detector performs is equality.
 *
 * `hammingDistance` is here for the near-duplicate search that is **not** built:
 * a Hamming-radius lookup needs a BK-tree or a Postgres extension, and a table
 * scan per upload is not an implementation of it. It is exported because the
 * property test that proves a re-encode keeps the hash stable has to measure
 * *how* stable, and a bare equality assertion would pass on a broken hash that
 * returned a constant.
 */

/**
 * The thumbnail a hash is computed from.
 *
 * Nine wide by eight tall, because each row contributes one bit per *adjacent
 * pair* — eight comparisons across nine pixels — giving 8 × 8 = 64 bits.
 */
export const PERCEPTUAL_HASH_WIDTH = 9;
export const PERCEPTUAL_HASH_HEIGHT = 8;

/** Bits produced, and therefore the hex length. */
export const PERCEPTUAL_HASH_BITS = (PERCEPTUAL_HASH_WIDTH - 1) * PERCEPTUAL_HASH_HEIGHT;
export const PERCEPTUAL_HASH_LENGTH = PERCEPTUAL_HASH_BITS / 4;

/** Shape of a stored hash, so a malformed one is refused rather than compared. */
const HASH_PATTERN = new RegExp(`^[0-9a-f]{${String(PERCEPTUAL_HASH_LENGTH)}}$`, 'u');

export function isPerceptualHash(value: string): boolean {
  return HASH_PATTERN.test(value);
}

/**
 * The dHash of one greyscale thumbnail, as lowercase hex.
 *
 * `pixels` is one byte per pixel in row-major order — exactly what
 * `sharp(...).greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer()`
 * produces. `fit: 'fill'` rather than `inside` is deliberate at the call site:
 * the hash must describe the same grid whatever the source aspect ratio, or two
 * crops of one photograph would disagree for a reason that is not about the
 * picture.
 *
 * A bit is set where a pixel is **strictly brighter** than the one to its
 * right. Strictly, so that a flat region — a blank wall, a letterboxed bar —
 * produces zeroes rather than a value that depends on floating-point noise.
 *
 * @throws RangeError when `pixels` is not exactly one byte per pixel of the
 *   expected grid. A silently truncated buffer would hash the top of the image
 *   and compare equal to anything that shared it.
 */
export function dHashFromGreyscale(pixels: Uint8Array): string {
  const expected = PERCEPTUAL_HASH_WIDTH * PERCEPTUAL_HASH_HEIGHT;
  if (pixels.length !== expected) {
    throw new RangeError(
      `A perceptual hash needs ${String(expected)} greyscale bytes (${String(
        PERCEPTUAL_HASH_WIDTH,
      )}×${String(PERCEPTUAL_HASH_HEIGHT)}), got ${String(pixels.length)}.`,
    );
  }

  let hex = '';
  let nibble = 0;
  let filled = 0;

  for (let row = 0; row < PERCEPTUAL_HASH_HEIGHT; row += 1) {
    for (let column = 0; column < PERCEPTUAL_HASH_WIDTH - 1; column += 1) {
      const index = row * PERCEPTUAL_HASH_WIDTH + column;
      const bit = (pixels[index] ?? 0) > (pixels[index + 1] ?? 0) ? 1 : 0;
      nibble = (nibble << 1) | bit;
      filled += 1;
      if (filled === 4) {
        hex += nibble.toString(16);
        nibble = 0;
        filled = 0;
      }
    }
  }

  return hex;
}

/**
 * How many of the 64 bits differ — 0 is the same picture, 32 is unrelated.
 *
 * Returns `null` for anything that is not a well-formed hash, so a corrupt
 * stored value reads as "cannot compare" rather than as a suspiciously good
 * match.
 */
export function hammingDistance(left: string, right: string): number | null {
  if (!isPerceptualHash(left) || !isPerceptualHash(right)) return null;

  let distance = 0;
  for (let index = 0; index < left.length; index += 1) {
    // Each hex character is four bits; xor then count the set ones.
    let diff = Number.parseInt(left[index] ?? '0', 16) ^ Number.parseInt(right[index] ?? '0', 16);
    while (diff !== 0) {
      distance += diff & 1;
      diff >>= 1;
    }
  }
  return distance;
}
