/**
 * The phone's AI layer (P84f · TASK-084f): what goes on the wire, and which
 * failures become the empty answer rather than an error.
 *
 * The two postures are the whole of it. `event.ai_generate` is a quota, so its
 * two routes throw everything; `gift.send` and `photo.insights` are booleans,
 * so a 503 or a body this build cannot read is "nothing to say" — and a **403
 * is neither**, because `can()` saying no is a different thing from the
 * platform having no ideas about somebody.
 */

import type { ErrorEnvelope } from '@jeiger/contracts';

const mockApi = jest.fn();
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, api: (...args: unknown[]) => mockApi(...args) };
});

import {
  EventAiDraftSchema,
  EventPlanSuggestionSchema,
  GiftSuggestionsSchema,
  GIFT_SUGGESTIONS_UNAVAILABLE,
  PhotoInsightsSchema,
  PHOTO_INSIGHTS_UNAVAILABLE,
  ProfileGuidanceSchema,
  PROFILE_GUIDANCE_UNAVAILABLE,
} from '@jeiger/contracts';

import { ApiError } from '@/lib/api/client';
import {
  generateEventDraft,
  giftSuggestions,
  photoInsights,
  profileGuidance,
  suggestEventPlan,
} from '@/lib/api/ai';

const EVENT = '9a111111-0000-4000-8000-000000000084';
const RECIPIENT = '9a111111-0000-4000-8000-000000000085';

function apiError(status: number, code: ErrorEnvelope['code'], reason?: string): ApiError {
  return new ApiError(status, {
    code,
    message: 'Refused.',
    fieldErrors: [],
    ...(reason === undefined ? {} : { details: { reason } }),
  } as ErrorEnvelope);
}

beforeEach(() => mockApi.mockReset());

describe('the quota posture — the two event routes', () => {
  it('drafts from a prompt, parsed with the wire schema', async () => {
    mockApi.mockResolvedValueOnce({ title: 'Skewers', description: 'Charcoal and sake.' });
    await generateEventDraft('skewers and sake');
    expect(mockApi).toHaveBeenCalledWith(
      { method: 'POST', path: '/events/ai-generate', body: { prompt: 'skewers and sake' } },
      EventAiDraftSchema,
    );
  });

  it('sends an empty planner box as no instruction at all, not as an empty one', async () => {
    mockApi.mockResolvedValueOnce({ venue: null, products: [], split: null });
    await suggestEventPlan(EVENT, '   ');
    expect(mockApi).toHaveBeenCalledWith(
      { method: 'POST', path: `/events/${EVENT}/ai-plan`, body: {} },
      EventPlanSuggestionSchema,
    );
  });

  it('sends the trimmed prompt when there is one', async () => {
    mockApi.mockResolvedValueOnce({ venue: null, products: [], split: null });
    await suggestEventPlan(EVENT, '  somewhere quiet  ');
    expect(mockApi).toHaveBeenCalledWith(
      expect.objectContaining({ body: { prompt: 'somewhere quiet' } }),
      EventPlanSuggestionSchema,
    );
  });

  it('throws the 503 rather than answering an empty draft', async () => {
    // The guard spent a generation and the route handed it back; there is no
    // "nothing to suggest" outcome to render in its place.
    mockApi.mockRejectedValueOnce(apiError(503, 'service_unavailable', 'ai_unavailable'));
    await expect(generateEventDraft('x')).rejects.toBeInstanceOf(ApiError);
    mockApi.mockRejectedValueOnce(apiError(503, 'service_unavailable', 'ai_unavailable'));
    await expect(suggestEventPlan(EVENT, '')).rejects.toBeInstanceOf(ApiError);
  });
});

describe('the boolean posture — gifts and the two profile routes', () => {
  it('asks for gift ideas about one recipient', async () => {
    mockApi.mockResolvedValueOnce({ available: false, items: [] });
    await giftSuggestions(RECIPIENT);
    expect(mockApi).toHaveBeenCalledWith(
      { path: `/gifts/suggestions?recipientUserId=${RECIPIENT}` },
      GiftSuggestionsSchema,
    );
  });

  it('POSTs both profile asks, because a GET is what a browser repeats', async () => {
    mockApi.mockResolvedValueOnce({ available: false, tips: [] });
    await profileGuidance();
    expect(mockApi).toHaveBeenCalledWith(
      { method: 'POST', path: '/me/profile/ai-guidance' },
      ProfileGuidanceSchema,
    );

    mockApi.mockResolvedValueOnce({ available: false, best: null, notes: [] });
    await photoInsights();
    expect(mockApi).toHaveBeenCalledWith(
      { method: 'POST', path: '/me/profile/ai-photo-insights' },
      PhotoInsightsSchema,
    );
  });

  it('turns a 503 into the catalogued empty answer', async () => {
    mockApi.mockRejectedValueOnce(apiError(503, 'service_unavailable'));
    await expect(giftSuggestions(RECIPIENT)).resolves.toEqual(GIFT_SUGGESTIONS_UNAVAILABLE);

    mockApi.mockRejectedValueOnce(apiError(503, 'service_unavailable'));
    await expect(profileGuidance()).resolves.toEqual(PROFILE_GUIDANCE_UNAVAILABLE);

    mockApi.mockRejectedValueOnce(apiError(503, 'service_unavailable'));
    await expect(photoInsights()).resolves.toEqual(PHOTO_INSIGHTS_UNAVAILABLE);
  });

  it('turns a 2xx body this build cannot read into the same empty answer', async () => {
    // `fetchJson` reports a schema mismatch with the response's own status.
    mockApi.mockRejectedValueOnce(apiError(200, 'internal_error'));
    await expect(giftSuggestions(RECIPIENT)).resolves.toEqual(GIFT_SUGGESTIONS_UNAVAILABLE);
  });

  it('never collapses a refusal into it — the step has to survive', async () => {
    // Telling somebody "no gift ideas for your friend" when what happened is
    // that their account does not carry the capability is a lie about the
    // friend.
    mockApi.mockRejectedValueOnce(apiError(403, 'forbidden', 'plan'));
    await expect(giftSuggestions(RECIPIENT)).rejects.toMatchObject({ status: 403 });

    mockApi.mockRejectedValueOnce(apiError(403, 'forbidden', 'flag'));
    await expect(photoInsights()).rejects.toMatchObject({ status: 403 });
  });

  it('never collapses a real fault either', async () => {
    mockApi.mockRejectedValueOnce(apiError(500, 'internal_error'));
    await expect(profileGuidance()).rejects.toBeInstanceOf(ApiError);
  });
});
