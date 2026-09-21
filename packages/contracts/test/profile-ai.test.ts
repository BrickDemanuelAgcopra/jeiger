/**
 * P84c · what a model may answer about somebody's own profile and photographs
 * (`PROF-4`), and what happens to everything else it says.
 *
 * The claims are ADR-096 §4's, for the third family: a tag that was not offered
 * is dropped, a tag among known ones loses its own entry rather than the
 * answer, and an answer with nothing left is not an answer.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AI_REASON_MAX,
  PHOTO_NOTE_MAX,
  PROFILE_GUIDANCE_TIP_MAX,
  imageTag,
  parsePhotoInsights,
  parseProfileGuidance,
  type AiCandidate,
  type PhotoCandidate,
  type ProfileGuidanceArea,
} from '../src/index.js';

const AREAS: AiCandidate<ProfileGuidanceArea>[] = [
  { tag: 'bio', value: { area: 'bio', label: 'Bio' } },
  { tag: 'photo', value: { area: 'photo', label: 'Photos' } },
  { tag: 'field.interests', value: { area: 'field.interests', label: 'Interests' } },
];

const PHOTOS: AiCandidate<PhotoCandidate>[] = [
  { tag: 'I1', value: { mediaId: '11111111-1111-4111-8111-111111111111' } },
  { tag: 'I2', value: { mediaId: '22222222-2222-4222-8222-222222222222' } },
];

describe('imageTag', () => {
  it('numbers from one, and does not collide with a product tag', () => {
    expect([0, 1, 9].map(imageTag)).toEqual(['I1', 'I2', 'I10']);
  });
});

const answer = (tips: { area: string; text: string }[]) => JSON.stringify({ tips });

describe('parseProfileGuidance', () => {
  it('resolves each tip to the area it named, keeping the model’s order', () => {
    const tips = parseProfileGuidance(
      answer([
        { area: 'field.interests', text: 'Pick three you would talk about.' },
        { area: 'bio', text: 'Say which bread.' },
      ]),
      AREAS,
    );

    expect(tips?.map((tip) => tip.area)).toEqual(['field.interests', 'bio']);
    expect(tips?.map((tip) => tip.label)).toEqual(['Interests', 'Bio']);
  });

  it('is case- and whitespace-tolerant about the tag', () => {
    expect(parseProfileGuidance(answer([{ area: '  BIO ', text: 'ok' }]), AREAS)).toHaveLength(1);
  });

  it('drops a tip about an area nobody offered, and keeps the rest', () => {
    const tips = parseProfileGuidance(
      answer([
        { area: 'field.invented', text: 'about a field that does not exist' },
        { area: 'bio', text: 'a real one' },
      ]),
      AREAS,
    );

    expect(tips?.map((tip) => tip.area)).toEqual(['bio']);
  });

  it('drops a second tip about the same area', () => {
    const tips = parseProfileGuidance(
      answer([
        { area: 'bio', text: 'first' },
        { area: 'bio', text: 'second' },
      ]),
      AREAS,
    );

    expect(tips).toHaveLength(1);
  });

  it('answers null for an answer every one of whose areas was invented', () => {
    expect(parseProfileGuidance(answer([{ area: 'nope', text: 'x' }]), AREAS)).toBeNull();
  });

  it('answers null for prose, for the wrong shape and for no areas at all', () => {
    expect(parseProfileGuidance('Here are some tips!', AREAS)).toBeNull();
    expect(parseProfileGuidance(JSON.stringify({ advice: [] }), AREAS)).toBeNull();
    expect(parseProfileGuidance(answer([{ area: 'bio', text: 'x' }]), [])).toBeNull();
  });

  it('drops a tip that is empty or over the bound, rather than truncating it', () => {
    const long = 'x'.repeat(AI_REASON_MAX + 1);
    expect(parseProfileGuidance(answer([{ area: 'bio', text: long }]), AREAS)).toBeNull();
    expect(parseProfileGuidance(answer([{ area: 'bio', text: '   ' }]), AREAS)).toBeNull();
  });

  it('reads the JSON out of a completion that also carries prose', () => {
    const tips = parseProfileGuidance(
      `Certainly! ${answer([{ area: 'bio', text: 'ok' }])} Hope that helps.`,
      AREAS,
    );

    expect(tips).toHaveLength(1);
  });

  it('never answers more tips than the bound, whatever the model says', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...AREAS.map((area) => area.tag)), { maxLength: 40 }),
        (tags) => {
          const tips = parseProfileGuidance(
            answer(tags.map((area) => ({ area, text: 'advice' }))),
            AREAS,
          );
          return (tips?.length ?? 0) <= Math.min(PROFILE_GUIDANCE_TIP_MAX, AREAS.length);
        },
      ),
    );
  });
});

describe('parsePhotoInsights', () => {
  it('resolves the best photo and its notes to media this account owns', () => {
    const parsed = parsePhotoInsights(
      JSON.stringify({
        best: 'I2',
        why: 'The light is on your face.',
        notes: [{ photo: 'I1', text: 'Sunglasses.' }],
      }),
      PHOTOS,
    );

    expect(parsed?.best?.mediaId).toBe(PHOTOS[1]?.value.mediaId);
    expect(parsed?.notes.map((note) => note.mediaId)).toEqual([PHOTOS[0]?.value.mediaId]);
  });

  it('drops a best photo that was never offered, and keeps the notes', () => {
    const parsed = parsePhotoInsights(
      JSON.stringify({ best: 'I9', why: 'x', notes: [{ photo: 'I1', text: 'ok' }] }),
      PHOTOS,
    );

    // The two halves fail independently, the way a business digest's three
    // parts do: a model that wrote a useful note wrote a useful note.
    expect(parsed?.best).toBeNull();
    expect(parsed?.notes).toHaveLength(1);
  });

  it('drops a best photo picked without a reason', () => {
    const parsed = parsePhotoInsights(
      JSON.stringify({ best: 'I1', notes: [{ photo: 'I2', text: 'ok' }] }),
      PHOTOS,
    );

    expect(parsed?.best).toBeNull();
  });

  it('answers null when neither half survived', () => {
    expect(
      parsePhotoInsights(
        JSON.stringify({ best: 'I9', why: 'x', notes: [{ photo: 'I8', text: 'y' }] }),
        PHOTOS,
      ),
    ).toBeNull();
    expect(parsePhotoInsights('I like the second one.', PHOTOS)).toBeNull();
  });

  it('answers a best photo with no notes at all', () => {
    const parsed = parsePhotoInsights(JSON.stringify({ best: 'I1', why: 'clear' }), PHOTOS);

    expect(parsed?.best?.mediaId).toBe(PHOTOS[0]?.value.mediaId);
    expect(parsed?.notes).toEqual([]);
  });

  it('drops a second note about the same photo', () => {
    const parsed = parsePhotoInsights(
      JSON.stringify({
        notes: [
          { photo: 'I1', text: 'first' },
          { photo: 'I1', text: 'second' },
        ],
      }),
      PHOTOS,
    );

    expect(parsed?.notes).toHaveLength(1);
  });

  it('never answers more notes than the bound', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom('I1', 'I2', 'I3', 'I4'), { maxLength: 40 }), (tags) => {
        const parsed = parsePhotoInsights(
          JSON.stringify({ notes: tags.map((photo) => ({ photo, text: 'note' })) }),
          PHOTOS,
        );
        return (parsed?.notes.length ?? 0) <= Math.min(PHOTO_NOTE_MAX, PHOTOS.length);
      }),
    );
  });
});
