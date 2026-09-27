/**
 * Smaller seams: the media queue's processor, `parseProbe`'s missing-field
 * branches, a moderator's recommendation decision (audited inside the same
 * transaction as the row and the aggregate), and the Review of the Day route.
 */

import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { TRANSCODE_JOB } from '../../../src/modules/content/media/media.constants.js';
import { MediaProcessor } from '../../../src/modules/content/media/transcode/media.processor.js';
import { parseProbe } from '../../../src/modules/content/media/transcode/video.probe.js';
import { AdminReviewsController } from '../../../src/modules/content/reviews/admin-reviews.controller.js';
import { ReviewsController } from '../../../src/modules/content/reviews/reviews.controller.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';

const at = new Date('2026-02-01T00:00:00.000Z');

const job = (name: string) =>
  ({ name, data: { mediaId: 'm' }, attemptsMade: 0, opts: { attempts: 3 } }) as never;

const probe = (streams: unknown[]) => JSON.stringify({ format: { duration: '4.5' }, streams });

describe('MediaProcessor', () => {
  it('runs a transcode job and throws on an unknown name', async () => {
    const transcodes = { run: vi.fn(async () => 'done') };
    const queues = { deadLetter: vi.fn(async () => undefined) };
    const processor = new MediaProcessor(queues as never, transcodes as never);
    expect(await processor.process(job(TRANSCODE_JOB))).toBe('done');
    expect(transcodes.run).toHaveBeenCalledWith('m');
    await expect(processor.process(job('mystery'))).rejects.toThrow(
      'Unknown job "mystery" on the media queue.',
    );
    expect(queues.deadLetter).not.toHaveBeenCalled();
  });
});

describe('parseProbe', () => {
  it('refuses a video stream with no dimensions', () => {
    expect(() => parseProbe(probe([{ codec_type: 'video' }]))).toThrow(/no dimensions/u);
    expect(() => parseProbe(probe([{ codec_type: 'video', width: 640 }]))).toThrow(
      /no dimensions/u,
    );
  });

  it('reads a missing codec name as null', () => {
    expect(
      parseProbe(
        probe([{ codec_type: 'video', width: 640, height: 480 }, { codec_type: 'audio' }]),
      ),
    ).toEqual({
      durationSeconds: 4.5,
      width: 640,
      height: 480,
      videoCodec: null,
      audioCodec: null,
    });
  });
});

describe('a moderator’s recommendation', () => {
  const principal = { id: 'moderator' } as Principal;
  const before = {
    id: 'rv',
    entityType: 'business',
    entityId: 'b',
    userId: 'u',
    rating: 4,
    text: 'Good',
    mediaIds: [],
    status: 'published',
    recommended: false,
    helpfulCount: 0,
    moderationNote: null,
    recommendationKind: 'spam',
    recommendationScore: '0.9',
    recommendationDecidedBy: null,
    recommendationDecidedAt: null,
    createdAt: at,
    updatedAt: at,
    editedAt: null,
  };

  function controller(found: boolean) {
    const after = {
      ...before,
      recommended: true,
      recommendationDecidedBy: 'moderator',
      recommendationDecidedAt: at,
    };
    const store = {
      findById: vi.fn(async () => (found ? before : null)),
      setModeratedRecommendation: vi.fn(async () => after),
    };
    const aggregates = { recompute: vi.fn(async () => undefined) };
    const audit = { record: vi.fn(async () => undefined) };
    const dataSource = {
      transaction: async <T>(run: (manager: unknown) => Promise<T>): Promise<T> => run('manager'),
    };
    return {
      store,
      aggregates,
      audit,
      controller: new AdminReviewsController(
        dataSource as never,
        store as never,
        {} as never,
        aggregates as never,
        audit as never,
      ),
    };
  }

  it('refuses a review that does not exist', async () => {
    const h = controller(false);
    await expect(
      h.controller.recommendation(principal, { reviewId: 'rv' }, {
        recommended: true,
        reason: 'appeal',
      } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(h.audit.record).not.toHaveBeenCalled();
  });

  it('writes the decision, rebuilds the aggregate and audits before and after', async () => {
    const h = controller(true);
    const response = await h.controller.recommendation(principal, { reviewId: 'rv' }, {
      recommended: true,
      reason: 'appeal upheld',
    } as never);

    expect(h.store.setModeratedRecommendation).toHaveBeenCalledWith(
      'rv',
      true,
      'moderator',
      'manager',
    );
    expect(h.aggregates.recompute).toHaveBeenCalledWith('business', 'b', 'manager');
    expect(h.audit.record).toHaveBeenCalledWith(
      {
        actorId: 'moderator',
        action: 'review.recommendation',
        entityType: 'review',
        entityId: 'rv',
        before: { recommended: false, recommendationKind: 'spam', recommendationDecidedBy: null },
        after: {
          recommended: true,
          recommendationKind: 'spam',
          recommendationDecidedBy: 'moderator',
          reason: 'appeal upheld',
        },
      },
      'manager',
    );
    expect(response.recommendation).toEqual({
      recommended: true,
      kind: 'spam',
      score: 0.9,
      decidedBy: 'moderator',
      decidedAt: at.toISOString(),
    });
  });
});

describe('the Review of the Day route', () => {
  it('answers null when nothing is picked, and the pick otherwise', async () => {
    expect(
      await new ReviewsController({} as never, { today: async () => null } as never).dayReview(),
    ).toBeNull();

    const review = {
      id: 'rv',
      entityType: 'business',
      entityId: 'b',
      userId: 'u',
      rating: 5,
      text: 'Superb',
      mediaIds: [],
      status: 'published',
      recommended: true,
      helpfulCount: 3,
      moderationNote: null,
      recommendationKind: null,
      recommendationScore: null,
      recommendationDecidedBy: null,
      recommendationDecidedAt: null,
      createdAt: at,
      updatedAt: at,
      editedAt: null,
    };
    const picked = await new ReviewsController(
      {} as never,
      {
        today: async () => ({
          day: '2026-02-01',
          review: { review, replies: [], feedback: [], votedHelpful: false },
          score: null,
          pickedAt: at,
        }),
      } as never,
    ).dayReview();
    expect(picked).toMatchObject({ day: '2026-02-01', score: null, pickedAt: at.toISOString() });
    expect(picked?.review.id).toBe('rv');
  });
});
