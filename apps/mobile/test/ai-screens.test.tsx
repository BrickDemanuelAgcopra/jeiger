/**
 * The phone's four AI surfaces (P84f · TASK-084f), with `@/lib/api/ai` mocked
 * at the module the components import — so what is under test is what a
 * surface does with an answer, a refusal and a fault.
 *
 * What it is worth asserting here is the thing a reader meets: on a fresh
 * deployment every prompt ships named and unregistered (PRD §12 q586, q592,
 * q593), so the **empty** answer is the normal outcome and the sentence it
 * produces is the surface. The refusal is the other one — and the whole point
 * of P84f's `aiDenialStep` is that those two sentences are different.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ErrorEnvelope, MediaView } from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

const IDS = {
  recipient: '9a000000-0000-4000-8000-000000000101',
  product: '9a000000-0000-4000-8000-000000000102',
  business: '9a000000-0000-4000-8000-000000000103',
  media: '9a000000-0000-4000-8000-000000000104',
  event: '9a000000-0000-4000-8000-000000000105',
};

const mockAi = {
  giftSuggestions: jest.fn(),
  profileGuidance: jest.fn(),
  photoInsights: jest.fn(),
  generateEventDraft: jest.fn(),
  suggestEventPlan: jest.fn(),
};
jest.mock('@/lib/api/ai', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/ai')>('@/lib/api/ai');
  return {
    ...actual,
    giftSuggestions: (...a: unknown[]) => mockAi.giftSuggestions(...a),
    profileGuidance: (...a: unknown[]) => mockAi.profileGuidance(...a),
    photoInsights: (...a: unknown[]) => mockAi.photoInsights(...a),
    generateEventDraft: (...a: unknown[]) => mockAi.generateEventDraft(...a),
    suggestEventPlan: (...a: unknown[]) => mockAi.suggestEventPlan(...a),
  };
});
const mockBrowser = { openBrowserAsync: jest.fn(async (_url: string) => undefined) };
jest.mock('expo-web-browser', () => ({
  openBrowserAsync: (url: string) => mockBrowser.openBrowserAsync(url),
}));

import { ApiError } from '@/lib/api/client';
import { AiDescription } from '@/components/events/AiDescription';
import { AiPlanner } from '@/components/events/AiPlanner';
import { GiftIdeas } from '@/components/gifts/GiftIdeas';
import { ProfileAiInsights } from '@/components/profile/AiInsights';

const wrap = (element: React.ReactElement) => <ThemeProvider>{element}</ThemeProvider>;

function refusal(status: number, reason?: string): ApiError {
  return new ApiError(status, {
    code: status === 403 ? 'forbidden' : 'service_unavailable',
    message: 'The API’s own words.',
    fieldErrors: [],
    ...(reason === undefined ? {} : { details: { reason } }),
  } as ErrorEnvelope);
}

const PHOTO = {
  id: IDS.media,
  kind: 'image',
  status: 'approved',
  variants: { thumb: { url: 'https://cdn.example/thumb.webp', width: 96, height: 96 } },
} as unknown as MediaView;

beforeEach(() => {
  for (const fn of Object.values(mockAi)) fn.mockReset();
  mockBrowser.openBrowserAsync.mockClear();
});

describe('gift ideas (feature map §33)', () => {
  it('asks nothing until the button is pressed — a read would bill a vendor per visit', async () => {
    await render(wrap(<GiftIdeas recipientUserId={IDS.recipient} recipientName="Alice" />));
    expect(mockAi.giftSuggestions).not.toHaveBeenCalled();
    expect(screen.queryByTestId('gift-ideas-unavailable')).toBeNull();
  });

  it('says what an empty answer means, which is the state every fresh deployment is in', async () => {
    mockAi.giftSuggestions.mockResolvedValueOnce({ available: false, items: [] });
    await render(wrap(<GiftIdeas recipientUserId={IDS.recipient} recipientName="Alice" />));

    fireEvent.press(screen.getByTestId('gift-ideas-ask'));
    await waitFor(() => {
      expect(screen.getByTestId('gift-ideas-unavailable')).toHaveTextContent(
        'No suggestions. Ideas come from what Alice has made public — a shared Wishlist or their interests.',
      );
    });
    expect(mockAi.giftSuggestions).toHaveBeenCalledWith(IDS.recipient);
  });

  it('words a refusal by its step, never as "no ideas about your friend"', async () => {
    mockAi.giftSuggestions.mockRejectedValueOnce(refusal(403, 'plan'));
    await render(wrap(<GiftIdeas recipientUserId={IDS.recipient} recipientName="Alice" />));

    fireEvent.press(screen.getByTestId('gift-ideas-ask'));
    await waitFor(() => {
      expect(screen.getByTestId('gift-ideas-denied')).toHaveTextContent(
        'Gift ideas are part of a paid plan.',
      );
    });
    expect(screen.queryByTestId('gift-ideas-unavailable')).toBeNull();
  });

  it('falls back to the API’s own words for a step with no sentence', async () => {
    // `quota` and `role` are `can()` steps this surface deliberately does not
    // word — see `AI_DENIAL_STEPS`.
    mockAi.giftSuggestions.mockRejectedValueOnce(refusal(403, 'role'));
    await render(wrap(<GiftIdeas recipientUserId={IDS.recipient} recipientName="Alice" />));

    fireEvent.press(screen.getByTestId('gift-ideas-ask'));
    await waitFor(() => {
      expect(screen.getByTestId('gift-ideas-error')).toHaveTextContent('The API’s own words.');
    });
  });

  it('opens the web checkout for a suggested product, because the card form stays on the web', async () => {
    mockAi.giftSuggestions.mockResolvedValueOnce({
      available: true,
      items: [
        {
          productId: IDS.product,
          productName: 'A chisel roll',
          businessId: IDS.business,
          businessName: 'Anvil & Oak',
          why: 'their wishlist is all hand tools',
        },
      ],
    });
    await render(wrap(<GiftIdeas recipientUserId={IDS.recipient} recipientName="Alice" />));

    fireEvent.press(screen.getByTestId('gift-ideas-ask'));
    await waitFor(() => expect(screen.getByTestId('gift-ideas')).toBeOnTheScreen());
    expect(
      screen.getByText('from Anvil & Oak — their wishlist is all hand tools'),
    ).toBeOnTheScreen();

    fireEvent.press(screen.getByTestId(`gift-idea-${IDS.product}`));
    const url = new URL(String(mockBrowser.openBrowserAsync.mock.calls[0]?.[0]));
    expect(url.pathname).toBe('/gifts/new');
    expect(url.searchParams.get('productId')).toBe(IDS.product);
  });
});

describe('profile guidance and photo feedback (PROF-4)', () => {
  it('offers no photo ask at all when there is nothing to look at, and says why', async () => {
    await render(wrap(<ProfileAiInsights photos={[]} />));
    expect(screen.getByTestId('photo-insights-no-photos')).toHaveTextContent('Add a photo first.');
    expect(screen.getByTestId('photo-insights-ask')).toBeDisabled();
    // The guidance half is about the fields, so it stands on its own.
    expect(screen.getByTestId('profile-guidance-ask')).not.toBeDisabled();
  });

  it('shows the platform’s label for an area, never the model’s wording of it', async () => {
    mockAi.profileGuidance.mockResolvedValueOnce({
      available: true,
      tips: [{ area: 'bio', label: 'About you', text: 'Say what you actually do at weekends.' }],
    });
    await render(wrap(<ProfileAiInsights photos={[]} />));

    fireEvent.press(screen.getByTestId('profile-guidance-ask'));
    await waitFor(() => expect(screen.getByTestId('profile-guidance')).toBeOnTheScreen());
    expect(screen.getByText('About you')).toBeOnTheScreen();
  });

  it('shows the photo answer when only one of its two halves survived', async () => {
    // `best` and `notes` fail independently: a model that picked no resolvable
    // photograph may still have written something worth reading.
    mockAi.photoInsights.mockResolvedValueOnce({
      available: true,
      best: null,
      notes: [{ mediaId: IDS.media, text: 'Cropped tight; step back a little.' }],
    });
    await render(wrap(<ProfileAiInsights photos={[PHOTO]} />));

    fireEvent.press(screen.getByTestId('photo-insights-ask'));
    await waitFor(() => expect(screen.getByTestId('photo-insights')).toBeOnTheScreen());
    expect(screen.getByText('Cropped tight; step back a little.')).toBeOnTheScreen();
  });

  it('offers nothing that would reorder a gallery — Best Photo is advice (q594)', async () => {
    mockAi.photoInsights.mockResolvedValueOnce({
      available: true,
      best: { mediaId: IDS.media, why: 'you are looking at the camera' },
      notes: [],
    });
    await render(wrap(<ProfileAiInsights photos={[PHOTO]} />));

    fireEvent.press(screen.getByTestId('photo-insights-ask'));
    await waitFor(() => expect(screen.getByTestId('photo-insights')).toBeOnTheScreen());
    expect(screen.queryByText(/use this photo|make this my|set as/iu)).toBeNull();
  });

  it('words a refusal by its step, and each panel refuses on its own', async () => {
    mockAi.profileGuidance.mockRejectedValueOnce(refusal(403, 'flag'));
    await render(wrap(<ProfileAiInsights photos={[PHOTO]} />));

    fireEvent.press(screen.getByTestId('profile-guidance-ask'));
    await waitFor(() => {
      expect(screen.getByTestId('profile-guidance-denied')).toHaveTextContent(
        'These suggestions are not available here yet.',
      );
    });
    expect(screen.queryByTestId('photo-insights-denied')).toBeNull();
  });
});

describe('the event description button (EVT-3)', () => {
  it('fills the form and saves nothing', async () => {
    const drafted: string[] = [];
    mockAi.generateEventDraft.mockResolvedValueOnce({
      title: 'A title the form keeps',
      description: 'Charcoal skewers and a short sake list.',
    });
    await render(wrap(<AiDescription onDraft={(text) => drafted.push(text)} />));

    fireEvent.changeText(screen.getByTestId('ai-description-prompt'), 'skewers and sake');
    // The button is disabled until there is a prompt, and RNTL's concurrent
    // render commits that on its own schedule.
    await waitFor(() => expect(screen.getByTestId('ai-description-ask')).not.toBeDisabled());
    fireEvent.press(screen.getByTestId('ai-description-ask'));

    await waitFor(() => expect(drafted).toEqual(['Charcoal skewers and a short sake list.']));
    // The title is discarded: the organizer typed one to make the draft, and
    // "write a description for me" did not offer to replace it.
    expect(screen.queryByText('A title the form keeps')).toBeNull();
  });

  it('will not ask with an empty prompt', async () => {
    await render(wrap(<AiDescription onDraft={jest.fn()} />));
    expect(screen.getByTestId('ai-description-ask')).toBeDisabled();
  });

  it('has one sentence for every refusal, because the key is a quota', async () => {
    mockAi.generateEventDraft.mockRejectedValueOnce(refusal(503, 'ai_unavailable'));
    await render(wrap(<AiDescription onDraft={jest.fn()} />));

    fireEvent.changeText(screen.getByTestId('ai-description-prompt'), 'skewers');
    await waitFor(() => expect(screen.getByTestId('ai-description-ask')).not.toBeDisabled());
    fireEvent.press(screen.getByTestId('ai-description-ask'));
    await waitFor(() => expect(screen.getByTestId('ai-description-error')).toBeOnTheScreen());
  });
});

describe('the event planner (feature map §33)', () => {
  it('suggests and applies nothing', async () => {
    mockAi.suggestEventPlan.mockResolvedValueOnce({
      venue: {
        businessId: IDS.business,
        name: 'The Anchor',
        why: 'walkable and quiet at seven',
      },
      products: [],
      split: { shares: [{ party: 'organizer', pct: 60 }], why: 'you chose the place' },
    });
    await render(wrap(<AiPlanner eventId={IDS.event} partyNames={{ organizer: 'You' }} />));

    fireEvent.press(screen.getByTestId('ai-plan-ask'));
    await waitFor(() => expect(screen.getByTestId('ai-plan')).toBeOnTheScreen());

    expect(screen.getByTestId('ai-plan-venue')).toHaveTextContent(
      'VenueThe Anchor — walkable and quiet at seven',
    );
    // The percentage is the model's, shown as it came — never snapped to a
    // legal step (ADR-096 §5).
    expect(screen.getByLabelText('You: 60%')).toBeOnTheScreen();
    expect(screen.getByText(/Nothing below has been saved/u)).toBeOnTheScreen();
    expect(screen.queryByText(/^Apply/u)).toBeNull();
  });

  it('draws no split for an event with no cost share', async () => {
    mockAi.suggestEventPlan.mockResolvedValueOnce({
      venue: null,
      products: [],
      split: { shares: [{ party: 'organizer', pct: 100 }], why: 'you are the only party' },
    });
    await render(wrap(<AiPlanner eventId={IDS.event} partyNames={null} />));

    fireEvent.press(screen.getByTestId('ai-plan-ask'));
    await waitFor(() => expect(screen.getByTestId('ai-plan')).toBeOnTheScreen());
    expect(screen.queryByTestId('ai-plan-split')).toBeNull();
  });

  it('has one sentence for every refusal, and no plan left under it', async () => {
    mockAi.suggestEventPlan.mockRejectedValueOnce(refusal(503, 'ai_unavailable'));
    await render(wrap(<AiPlanner eventId={IDS.event} partyNames={null} />));

    fireEvent.press(screen.getByTestId('ai-plan-ask'));
    await waitFor(() => expect(screen.getByTestId('ai-plan-error')).toBeOnTheScreen());
    expect(screen.queryByTestId('ai-plan')).toBeNull();
  });
});
