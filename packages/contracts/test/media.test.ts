/**
 * The media vocabulary (`MED-1`).
 *
 * Three of these assertions guard a boundary rather than a shape:
 *
 *  - `MEDIA_OWNER_TYPES` has no duplicates, because `apps/api`'s
 *    `MediaOwnerRegistry` is keyed by it and a repeated key would mean one
 *    module silently claiming another's entity.
 *  - `MediaVariantSchema` carries a `key`, never a URL — a stored URL either
 *    outlives its expiry or leaks an unapproved object.
 *  - `MediaDecisionSchema` refuses a rejection with no note, because an
 *    accusation with no reason cannot be appealed.
 */

import { describe, expect, it } from 'vitest';

import {
  BEFORE_AFTER_ROLES,
  GALLERY_ORDERS,
  IMAGE_VARIANT_NAMES,
  MEDIA_KINDS,
  MEDIA_OWNER_TYPES,
  MEDIA_STATUSES,
  MEDIA_VARIANT_NAMES,
  MediaDecisionSchema,
  MediaReorderSchema,
  MediaReportSchema,
  MediaSchema,
  MediaUpdateSchema,
  MediaUploadSchema,
  MediaVariantSchema,
  MediaVariantsSchema,
  ModerationVerdictSchema,
  VIDEO_VARIANT_NAMES,
  isMediaOwnerType,
} from '../src/media.js';

const ID = '11111111-2222-4333-8444-555555555555';

describe('the closed sets', () => {
  it.each([
    ['MEDIA_OWNER_TYPES', MEDIA_OWNER_TYPES],
    ['MEDIA_KINDS', MEDIA_KINDS],
    ['MEDIA_STATUSES', MEDIA_STATUSES],
    ['MEDIA_VARIANT_NAMES', MEDIA_VARIANT_NAMES],
    ['BEFORE_AFTER_ROLES', BEFORE_AFTER_ROLES],
    ['GALLERY_ORDERS', GALLERY_ORDERS],
  ])('%s has no duplicates', (_name, values) => {
    expect(new Set(values).size).toBe(values.length);
  });

  it('covers every owner type feature map §17 names, plus §19/§24 attachments and §30 selfies', () => {
    // profile, business, product, group cover, event cover, review media — and
    // `conversation`, which is §19's chat media and §24's business-thread
    // attachments. The owner is the conversation rather than the message
    // because a client uploads before it sends; see `media.ts`. And P70's
    // `verification` — a selfie, private for ever (`media.public_owner_types` refuses it).
    expect([...MEDIA_OWNER_TYPES].toSorted()).toEqual([
      'business',
      // P90: the CMS's images (§35) — public, like a published page.
      'cms',
      'conversation',
      'event',
      'group',
      // P100a: a Pro Network's logo and header (§27) — public, like a group's.
      'network',
      // TASK-295: a permit's proof files — private.
      'permit',
      'product',
      'profile',
      'review',
      // P80: a Request-a-Quote project's photos — private, like a selfie.
      'service_project',
      // TASK-282: a venue's QR and an organizer's receipt — private.
      'venue_payment',
      'verification',
    ]);
  });

  it('splits the variant names into the image ladder, the video pair and the animated poster', () => {
    // TASK-172 · q1273: `animated` is a `poster` upload's animated WebP.
    expect([...IMAGE_VARIANT_NAMES, ...VIDEO_VARIANT_NAMES, 'animated'].toSorted()).toEqual(
      [...MEDIA_VARIANT_NAMES].toSorted(),
    );
  });

  it('narrows a string safely', () => {
    expect(isMediaOwnerType('business')).toBe(true);
    expect(isMediaOwnerType('invoice')).toBe(false);
  });
});

describe('a variant', () => {
  const variant = {
    name: 'thumb',
    key: 'media/profile/a/b/thumb.webp',
    contentType: 'image/webp',
    bytes: 1_024,
    width: 320,
    height: 240,
  };

  it('carries an object key and no URL', () => {
    expect(MediaVariantSchema.parse(variant)).toEqual(variant);
    // A URL on the row is either an expired signed one or a leaked private one.
    expect(MediaVariantSchema.safeParse({ ...variant, url: 'https://x/y' }).success).toBe(false);
  });

  it('allows a duration only where one makes sense', () => {
    expect(
      MediaVariantSchema.parse({ ...variant, name: 'mp4', durationSeconds: 12.5 }),
    ).toMatchObject({ durationSeconds: 12.5 });
  });

  it('refuses a zero-sized image, which would be a produced file that is not there', () => {
    expect(MediaVariantSchema.safeParse({ ...variant, width: 0 }).success).toBe(false);
  });
});

describe('the variants record', () => {
  it('is partial: an image has no mp4 and a pending video has nothing', () => {
    expect(MediaVariantsSchema.parse({}).mp4).toBeUndefined();
    expect(
      MediaVariantsSchema.parse({
        thumb: {
          name: 'thumb',
          key: 'k',
          contentType: 'image/webp',
          bytes: 1,
          width: 1,
          height: 1,
        },
      }),
    ).toHaveProperty('thumb');
  });

  it('holds a voice note as one dimensionless audio variant (P71)', () => {
    const audio = {
      name: 'audio',
      key: 'media/conversation/c/m/audio.m4a',
      contentType: 'audio/mp4',
      bytes: 48_000,
      durationSeconds: 6.2,
    };
    expect(MediaVariantsSchema.parse({ audio })).toEqual({ audio });
    // Audio has no width; an image variant still must.
    expect(MediaVariantsSchema.safeParse({ audio: { ...audio, width: 1 } }).success).toBe(false);
    expect(MediaVariantsSchema.safeParse({ audio: { ...audio, durationSeconds: 0 } }).success).toBe(
      false,
    );
    expect(MEDIA_KINDS).toContain('audio');
  });

  it('refuses a variant name outside the closed set', () => {
    expect(
      MediaVariantsSchema.safeParse({
        huge: { name: 'huge', key: 'k', contentType: 'image/webp', bytes: 1, width: 1, height: 1 },
      }).success,
    ).toBe(false);
  });
});

describe('a moderation verdict', () => {
  it('keeps the reasoning whatever the outcome', () => {
    const verdict = ModerationVerdictSchema.parse({
      status: 'rejected',
      pipeline: 'rules-only',
      decidedAt: '2026-09-08T10:00:00.000Z',
      signals: [{ key: 'hash.previously_rejected', detail: 'Seen before.' }],
    });
    expect(verdict.signals).toHaveLength(1);
  });

  it('leaves the signal keys open, because P85 owns the detectors', () => {
    expect(
      ModerationVerdictSchema.safeParse({
        status: 'approved',
        pipeline: 'ai',
        decidedAt: '2026-09-08T10:00:00.000Z',
        signals: [{ key: 'nudity', score: 0.03 }],
      }).success,
    ).toBe(true);
  });

  it('bounds a detector score to 0…1', () => {
    expect(
      ModerationVerdictSchema.safeParse({
        status: 'approved',
        pipeline: 'ai',
        decidedAt: '2026-09-08T10:00:00.000Z',
        signals: [{ key: 'nudity', score: 7 }],
      }).success,
    ).toBe(false);
  });
});

describe('the upload payload', () => {
  it('has no field asserting what the file is', () => {
    const parsed = MediaUploadSchema.parse({ ownerType: 'profile', ownerId: ID });
    expect(Object.keys(parsed)).toEqual(['ownerType', 'ownerId']);
    // `kind`, `mimeType` and `size` are conclusions the server reaches from the
    // bytes; `.strict()` is what makes sending one an error rather than a lie
    // the pipeline might one day read.
    expect(
      MediaUploadSchema.safeParse({ ownerType: 'profile', ownerId: ID, kind: 'image' }).success,
    ).toBe(false);
  });

  it('rejects a caption past the column length', () => {
    expect(
      MediaUploadSchema.safeParse({ ownerType: 'profile', ownerId: ID, caption: 'x'.repeat(501) })
        .success,
    ).toBe(false);
  });
});

describe('an update', () => {
  it('accepts a null to clear a field', () => {
    expect(MediaUpdateSchema.parse({ caption: null })).toEqual({ caption: null });
  });

  it('refuses an empty body rather than writing nothing and answering 200', () => {
    expect(MediaUpdateSchema.safeParse({}).success).toBe(false);
  });

  it('refuses to move an item’s status or position', () => {
    expect(MediaUpdateSchema.safeParse({ status: 'approved' }).success).toBe(false);
    expect(MediaUpdateSchema.safeParse({ position: 0 }).success).toBe(false);
  });
});

describe('a reorder', () => {
  it('refuses a repeated id, which has no defined outcome', () => {
    expect(MediaReorderSchema.safeParse({ mediaIds: [ID, ID] }).success).toBe(false);
  });

  it('accepts a list of distinct ids', () => {
    expect(
      MediaReorderSchema.safeParse({ mediaIds: [ID, '22222222-2222-4333-8444-555555555555'] })
        .success,
    ).toBe(true);
  });
});

describe('a report', () => {
  it('takes a catalogue key, not prose', () => {
    expect(MediaReportSchema.safeParse({ reason: 'weapon' }).success).toBe(true);
    expect(MediaReportSchema.safeParse({ reason: 'This is awful' }).success).toBe(false);
  });
});

describe('a moderator’s decision', () => {
  it('refuses a rejection with no note', () => {
    // An accusation with no reason cannot be appealed.
    expect(MediaDecisionSchema.safeParse({ status: 'rejected' }).success).toBe(false);
    expect(MediaDecisionSchema.safeParse({ status: 'rejected', note: '   ' }).success).toBe(false);
    expect(MediaDecisionSchema.safeParse({ status: 'rejected', note: 'Nudity.' }).success).toBe(
      true,
    );
  });

  it('does not require a note to approve', () => {
    expect(MediaDecisionSchema.safeParse({ status: 'approved' }).success).toBe(true);
  });

  it('offers no way to set an item back to pending', () => {
    expect(MediaDecisionSchema.safeParse({ status: 'pending' }).success).toBe(false);
  });
});

describe('the wire shape of a row', () => {
  it('round-trips', () => {
    const media = {
      id: ID,
      ownerType: 'business',
      ownerId: ID,
      kind: 'image',
      status: 'approved',
      sensitive: false,
      variants: {},
      caption: null,
      label: null,
      beforeAfter: null,
      position: 0,
      viewCount: 12,
      createdAt: '2026-09-08T10:00:00.000Z',
      updatedAt: '2026-09-08T10:00:00.000Z',
    };
    expect(MediaSchema.parse(media)).toEqual(media);
  });
});
