/**
 * The screens TASK-087f added (`EVT-10`, `PROF-6`; P87f).
 *
 * The one that earns a test more than the others is the **scanner**:
 * `onBarcodeScanned` fires from the native side many times a second for as long
 * as a code is in frame, and everything about how this screen behaves in a room
 * follows from accepting exactly one of those frames. A device cannot be shown
 * a QR by Detox, so this is where that rule is proved; the emulator run proves
 * the camera mounts and the typed half works end to end.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type { ErrorEnvelope } from '@jeiger/contracts';

const mockAds = { promotionPackages: jest.fn(), myBoosts: jest.fn(), cancelBoost: jest.fn() };
jest.mock('@/lib/api/ads', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/ads')>('@/lib/api/ads');
  return {
    ...actual,
    promotionPackages: (...a: unknown[]) => mockAds.promotionPackages(...a),
    myBoosts: (...a: unknown[]) => mockAds.myBoosts(...a),
    cancelBoost: (...a: unknown[]) => mockAds.cancelBoost(...a),
  };
});

const mockInstant = { mintDatingCode: jest.fn(), scanDatingCode: jest.fn() };
jest.mock('@/lib/api/instant-match', () => ({
  mintDatingCode: (...a: unknown[]) => mockInstant.mintDatingCode(...a),
  scanDatingCode: (...a: unknown[]) => mockInstant.scanDatingCode(...a),
}));

const mockLinks = {
  recommendProfile: jest.fn(),
  readRecommendation: jest.fn(),
  acceptRecommendation: jest.fn(),
  sentRecommendations: jest.fn(),
  revokeRecommendation: jest.fn(),
};
jest.mock('@/lib/api/recommendations', () => ({
  recommendProfile: (...a: unknown[]) => mockLinks.recommendProfile(...a),
  readRecommendation: (...a: unknown[]) => mockLinks.readRecommendation(...a),
  acceptRecommendation: (...a: unknown[]) => mockLinks.acceptRecommendation(...a),
  sentRecommendations: (...a: unknown[]) => mockLinks.sentRecommendations(...a),
  revokeRecommendation: (...a: unknown[]) => mockLinks.revokeRecommendation(...a),
}));

const mockFlags = jest.fn();
jest.mock('@/lib/api/flags', () => ({ myFlagsOf: (...a: unknown[]) => mockFlags(...a) }));

const mockEvent = jest.fn();
jest.mock('@/lib/api/events', () => ({ event: (...a: unknown[]) => mockEvent(...a) }));

/** The camera's props, captured so a test can fire frames at the screen. */
const mockCamera: { onBarcodeScanned?: (result: { data: string }) => void } = {};
jest.mock('expo-camera', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    useCameraPermissions: () => [{ granted: true }, jest.fn().mockResolvedValue({ granted: true })],
    CameraView: (props: { testID?: string; onBarcodeScanned?: (r: { data: string }) => void }) => {
      mockCamera.onBarcodeScanned = props.onBarcodeScanned;
      return React.createElement(View, { testID: props.testID });
    },
  };
});

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
const mockParams: Record<string, string> = { eventId: 'e-1', userId: 'u-1', t: 'a'.repeat(43) };
/*
 * `router` is delegated rather than handed over, and that is not a style
 * choice. A `jest.mock` factory runs when the module is first required, which
 * Babel puts **before** this file's own `const` initialisers — so a factory
 * that writes `router: mockRouter` freezes `undefined` into the module's
 * exports and every `router.push` in a screen is a TypeError at press time.
 * An arrow body reads the binding when it is called, by which time it exists.
 */
jest.mock('expo-router', () => ({
  router: {
    push: (...args: unknown[]) => mockRouter.push(...args),
    replace: (...args: unknown[]) => mockRouter.replace(...args),
    back: (...args: unknown[]) => mockRouter.back(...args),
  },
  usePathname: () => '/',
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void | (() => void)) => {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => effect(), [effect]);
  },
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

import { Share } from 'react-native';

import { ApiError } from '@/lib/api/client';
import BoostScreen from '../app/events/[eventId]/boost';
import DatingCodeScreen from '../app/events/[eventId]/dating-code';
import ScanScreen from '../app/events/[eventId]/scan';
import RecommendationLinkScreen from '../app/r';
import SentRecommendationsScreen from '../app/settings/recommendations';
import { RecommendPanel } from '@/components/profile/RecommendPanel';

const TOKEN = 'a'.repeat(43);
const wrap = (element: React.ReactElement) => <ThemeProvider>{element}</ThemeProvider>;

/**
 * An API refusal, with the envelope code the filter actually sends.
 *
 * `CODE_BY_STATUS` is what decides it, and a 401 is `unauthenticated` — which
 * is the whole of how the landing screen tells "your session ended" from "this
 * link does not work". A helper that stamped every status `forbidden` would
 * have made that case untestable.
 */
const ENVELOPE_CODES: Readonly<Record<number, string>> = {
  400: 'validation_failed',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  410: 'gone',
  503: 'service_unavailable',
};

function failure(status: number, reason?: string, message = 'Refused.'): ApiError {
  return new ApiError(status, {
    code: ENVELOPE_CODES[status] ?? 'internal_error',
    message,
    fieldErrors: [],
    details: reason === undefined ? {} : { reason },
  } as unknown as ErrorEnvelope);
}

/**
 * The organizer's view of an event.
 *
 * `isOrganizerEvent` is `'state' in view` — PDD §8.1's negotiation state is on
 * the organizer body and on no other — so that key is what makes this fixture
 * the organizer's, not a role name.
 */
function organizerEvent() {
  return { id: 'e-1', type: 'meetup', status: 'published', title: 'A meetup', state: 'Draft' };
}

beforeEach(() => {
  jest.clearAllMocks();
  delete mockCamera.onBarcodeScanned;
});

/* --------------------------------------------------------------- scanner */

describe('the Instant Match scanner', () => {
  it('accepts exactly one frame however many the camera sends', async () => {
    /*
     * The whole point. `onBarcodeScanned` fires continuously while a code is in
     * frame, so without the synchronous guard one QR held up for a second is a
     * dozen `POST`s against a 120-an-hour bucket — and the second of them is
     * `code_used` against the match the first one just made.
     */
    mockInstant.scanDatingCode.mockResolvedValue({
      match: { id: 'm-1', conversationId: 'c-1' },
      created: true,
    });
    await render(wrap(<ScanScreen />));
    await fireEvent.press(screen.getByTestId('instant-match-open-camera'));
    await waitFor(() => expect(mockCamera.onBarcodeScanned).toBeDefined());

    await act(() => {
      for (let frame = 0; frame < 12; frame += 1) mockCamera.onBarcodeScanned?.({ data: TOKEN });
    });

    await waitFor(() => expect(screen.getByTestId('instant-match-result')).toBeTruthy());
    expect(mockInstant.scanDatingCode).toHaveBeenCalledTimes(1);
    expect(mockInstant.scanDatingCode).toHaveBeenCalledWith('e-1', TOKEN);
  });

  it('ignores a QR that is not one of ours, and stays armed for one that is', async () => {
    mockInstant.scanDatingCode.mockResolvedValue({
      match: { id: 'm-1', conversationId: null },
      created: true,
    });
    await render(wrap(<ScanScreen />));
    await fireEvent.press(screen.getByTestId('instant-match-open-camera'));
    await waitFor(() => expect(mockCamera.onBarcodeScanned).toBeDefined());

    // A Wi-Fi QR, a URL and somebody's boarding pass: nothing is sent, and the
    // screen says nothing, because a scanner that complained about every poster
    // in the room would be unusable.
    await act(() => {
      mockCamera.onBarcodeScanned?.({ data: 'WIFI:S:cafe;T:WPA;P:hunter2;;' });
      mockCamera.onBarcodeScanned?.({ data: 'https://example.com' });
      mockCamera.onBarcodeScanned?.({ data: 'a'.repeat(20) });
    });
    expect(mockInstant.scanDatingCode).not.toHaveBeenCalled();
    expect(screen.queryByTestId('instant-match-refused')).toBeNull();

    await act(() => mockCamera.onBarcodeScanned?.({ data: TOKEN }));
    await waitFor(() => expect(mockInstant.scanDatingCode).toHaveBeenCalledTimes(1));
  });

  it('takes a typed code, because a camera is not the only way to read one', async () => {
    mockInstant.scanDatingCode.mockResolvedValue({
      match: { id: 'm-1', conversationId: 'c-1' },
      created: false,
    });
    await render(wrap(<ScanScreen />));
    await fireEvent.changeText(screen.getByTestId('instant-match-typed'), TOKEN);
    await fireEvent.press(screen.getByTestId('instant-match-submit'));

    await waitFor(() => expect(screen.getByTestId('instant-match-result')).toBeTruthy());
    expect(mockInstant.scanDatingCode).toHaveBeenCalledWith('e-1', TOKEN);
    // `created: false` is a retry answered with the same match, not an error.
    expect(screen.getByText(/already matched/u)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('instant-match-open-chat'));
    expect(mockRouter.push).toHaveBeenCalledWith('/messages/c-1');
  });

  it('draws Date Mode as its own sentence and re-arms after any other refusal', async () => {
    mockInstant.scanDatingCode.mockRejectedValueOnce(failure(403, 'mode'));
    await render(wrap(<ScanScreen />));
    await fireEvent.changeText(screen.getByTestId('instant-match-typed'), TOKEN);
    await fireEvent.press(screen.getByTestId('instant-match-submit'));
    await waitFor(() => expect(screen.getByTestId('instant-match-mode-off')).toBeTruthy());

    mockInstant.scanDatingCode.mockRejectedValueOnce(
      failure(409, 'not_open', 'Scanning has not opened yet.'),
    );
    await fireEvent.press(screen.getByTestId('instant-match-submit'));
    await waitFor(() => expect(screen.getByTestId('instant-match-refused')).toBeTruthy());
    expect(screen.getByText('Scanning has not opened yet.')).toBeTruthy();
  });
});

/* ----------------------------------------------------------- dating code */

describe('the dating-code screen', () => {
  const code = {
    eventId: 'e-1',
    code: TOKEN,
    issuedAt: '2026-09-24T18:00:00.000Z',
    opensAt: '2026-09-24T18:00:00.000Z',
    closesAt: '2026-09-25T20:00:00.000Z',
    open: true,
  };

  it('mints only when asked, and asking again mints again', async () => {
    // A screen that minted on focus would invalidate the code in somebody's
    // hand every time they came back to it.
    mockInstant.mintDatingCode.mockResolvedValue(code);
    await render(wrap(<DatingCodeScreen />));
    expect(mockInstant.mintDatingCode).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('dating-code-mint'));
    await waitFor(() => expect(screen.getByTestId('dating-code-qr')).toBeTruthy());
    expect(screen.getByTestId('dating-code-text')).toHaveTextContent(TOKEN);

    await fireEvent.press(screen.getByTestId('dating-code-mint'));
    await waitFor(() => expect(mockInstant.mintDatingCode).toHaveBeenCalledTimes(2));
  });

  it('says when scanning opens rather than only that it has not', async () => {
    // Minting is allowed before the window precisely so this sentence exists.
    mockInstant.mintDatingCode.mockResolvedValue({ ...code, open: false });
    await render(wrap(<DatingCodeScreen />));
    await fireEvent.press(screen.getByTestId('dating-code-mint'));
    await waitFor(() =>
      expect(screen.getByTestId('dating-code-window')).toHaveTextContent(/Scanning opens at/u),
    );
  });

  it('shows no code at all when the API refused, rather than a stale one', async () => {
    mockInstant.mintDatingCode.mockResolvedValueOnce(code);
    await render(wrap(<DatingCodeScreen />));
    await fireEvent.press(screen.getByTestId('dating-code-mint'));
    await waitFor(() => expect(screen.getByTestId('dating-code-qr')).toBeTruthy());

    mockInstant.mintDatingCode.mockRejectedValueOnce(failure(403, 'mode'));
    await fireEvent.press(screen.getByTestId('dating-code-mint'));
    await waitFor(() => expect(screen.getByTestId('dating-code-mode-off')).toBeTruthy());
    expect(screen.queryByTestId('dating-code-qr')).toBeNull();
  });
});

/* ------------------------------------------------------------------ boost */

const boost = (status: string) => ({
  id: `b-${status}`,
  owner: { type: 'organizer', id: 'me' },
  kind: 'event_boost',
  status,
  subject: { type: 'event', id: 'e-1' },
  creative: { headline: 'Come along', body: null, imageMediaId: null, cta: 'view' },
  currency: 'GBP',
  priceMinor: 1500,
  statusNote: null,
});

describe('the Boost screen', () => {
  const pkg = {
    id: 'p-1',
    code: 'boost_7d',
    kind: 'event_boost',
    name: 'Seven days',
    description: null,
    durationDays: 7,
    placements: ['search'],
    active: true,
    prices: [{ country: 'GB', currency: 'GBP', amountMinor: 1500 }],
  };
  it('asks both flags for itself, because the routes it reads ask neither', async () => {
    mockEvent.mockResolvedValue(organizerEvent());
    mockFlags.mockResolvedValue({ ads: true, event_boost: false });
    mockAds.promotionPackages.mockResolvedValue([pkg]);
    mockAds.myBoosts.mockResolvedValue([]);

    await render(wrap(<BoostScreen />));
    await waitFor(() => expect(screen.getByTestId('boost-off')).toBeTruthy());
    expect(mockFlags).toHaveBeenCalledWith(['ads', 'event_boost']);
    // Either one off is the whole feature off — `boostsOn`'s own rule — and the
    // buying half must not be drawn for a purchase the service would refuse.
    expect(screen.queryByTestId('boost-buy')).toBeNull();
  });

  it('keeps listing and cancelling whatever the flags say', async () => {
    mockEvent.mockResolvedValue(organizerEvent());
    mockFlags.mockResolvedValue({ ads: false, event_boost: false });
    mockAds.promotionPackages.mockResolvedValue([]);
    mockAds.myBoosts.mockResolvedValue([boost('active')]);
    mockAds.cancelBoost.mockResolvedValue(boost('cancelled'));

    await render(wrap(<BoostScreen />));
    await waitFor(() => expect(screen.getByTestId('boost-list')).toBeTruthy());
    // Turning the capability off must stop new purchases, not strand money.
    await fireEvent.press(screen.getByTestId('boost-cancel-b-active'));
    await waitFor(() => expect(mockAds.cancelBoost).toHaveBeenCalledWith('b-active'));
  });

  it('offers Cancel exactly where the transition table does', async () => {
    mockEvent.mockResolvedValue(organizerEvent());
    mockFlags.mockResolvedValue({ ads: true, event_boost: true });
    mockAds.promotionPackages.mockResolvedValue([pkg]);
    mockAds.myBoosts.mockResolvedValue([boost('active'), boost('completed')]);

    await render(wrap(<BoostScreen />));
    await waitFor(() => expect(screen.getByTestId('boost-list')).toBeTruthy());
    expect(screen.getByTestId('boost-cancel-b-active')).toBeTruthy();
    expect(screen.queryByTestId('boost-cancel-b-completed')).toBeNull();
    // Only the two the cap counts, out of the two on screen.
    expect(screen.getByText('1 boost running or waiting')).toBeTruthy();
  });

  it('shows the price for a package sold only in this market', async () => {
    /*
     * `GET /ads/packages` resolves the caller's country and narrows `prices` to
     * **one** entry, so a buyer in GB is sent a row whose `country` is `'GB'`
     * rather than `null`. A screen that re-resolved with `packagePriceFor(…,
     * undefined)` would ask that list for its *global* row, find none, and draw
     * a package with no price — q681 wearing a different hat, and the first
     * draft of this screen did exactly that.
     */
    mockEvent.mockResolvedValue(organizerEvent());
    mockFlags.mockResolvedValue({ ads: true, event_boost: true });
    mockAds.promotionPackages.mockResolvedValue([
      { ...pkg, prices: [{ country: 'GB', currency: 'GBP', amountMinor: 1500 }] },
    ]);
    mockAds.myBoosts.mockResolvedValue([]);

    await render(wrap(<BoostScreen />));
    await waitFor(() => expect(screen.getByTestId('boost-package-boost_7d')).toBeTruthy());
    expect(screen.getByText(/£15\.00/u)).toBeTruthy();
  });

  it('sends the person to the browser to pay, and says so before they go', async () => {
    mockEvent.mockResolvedValue(organizerEvent());
    mockFlags.mockResolvedValue({ ads: true, event_boost: true });
    mockAds.promotionPackages.mockResolvedValue([pkg]);
    mockAds.myBoosts.mockResolvedValue([]);

    await render(wrap(<BoostScreen />));
    await waitFor(() => expect(screen.getByTestId('boost-buy')).toBeTruthy());
    expect(screen.getByTestId('boost-buy')).toHaveTextContent(/browser/u);
    expect(screen.getByTestId('boost-package-boost_7d')).toBeTruthy();
  });

  it('refuses to draw anything for somebody who does not organize the event', async () => {
    // `assertOrganizerOwned` admits the organizer alone (q660), so a screen
    // drawn for anybody else could only ever refuse.
    const { state: _organizerOnly, ...publicView } = organizerEvent();
    mockEvent.mockResolvedValue(publicView);
    mockFlags.mockResolvedValue({ ads: true, event_boost: true });
    mockAds.promotionPackages.mockResolvedValue([pkg]);
    mockAds.myBoosts.mockResolvedValue([]);

    await render(wrap(<BoostScreen />));
    await waitFor(() => expect(screen.getByTestId('boost-not-yours')).toBeTruthy());
    expect(screen.queryByTestId('boost-buy')).toBeNull();
    expect(screen.queryByTestId('boost-list')).toBeNull();
  });
});

/* --------------------------------------------------------- recommendations */

describe('recommending a profile', () => {
  it('hands the https link to the share sheet and keeps nothing', async () => {
    /*
     * The mint is the one answer that carries the URL, and the https form is
     * what it shares: `jeiger://…` arrives in a friend's messaging app as an
     * unclickable string for everybody who has not installed JEIGER, which is
     * most of the point of recommending a profile to one.
     */
    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as never);
    mockLinks.recommendProfile.mockResolvedValue({
      recommendation: { id: 'r-1' },
      url: 'https://jeiger.app/r?t=abc',
      appUrl: 'jeiger://r?t=abc',
    });

    await render(wrap(<RecommendPanel userId="u-1" displayName="Ada" mine={false} />));
    await fireEvent.press(screen.getByTestId('recommend-share'));
    await waitFor(() => expect(share).toHaveBeenCalled());
    expect(share.mock.calls[0]?.[0]).toEqual({
      message: 'https://jeiger.app/r?t=abc',
      url: 'https://jeiger.app/r?t=abc',
    });
    share.mockRestore();
  });

  it('says plainly when the subject has turned sharing off', async () => {
    // A sharer can already see the profile, so hiding the reason would teach
    // them nothing about a deliberate choice somebody made.
    mockLinks.recommendProfile.mockRejectedValue(
      failure(409, 'sharing_off', 'This profile cannot be recommended.'),
    );
    await render(wrap(<RecommendPanel userId="u-1" displayName="Ada" mine={false} />));
    await fireEvent.press(screen.getByTestId('recommend-share'));
    await waitFor(() =>
      expect(screen.getByTestId('recommend-message')).toHaveTextContent(
        'This profile cannot be recommended.',
      ),
    );
  });
});

describe('the recommendation link screen', () => {
  const view = {
    recommendedBy: 'Ben',
    subjectDisplayName: 'Ada',
    expiresAt: '2026-10-01T12:00:00.000Z',
    acceptedByYou: false,
  };

  it('reads without spending, and spends only when the button is pressed', async () => {
    mockLinks.readRecommendation.mockResolvedValue(view);
    mockLinks.acceptRecommendation.mockResolvedValue({ userId: 'u-9', accepted: true });

    await render(wrap(<RecommendationLinkScreen />));
    await waitFor(() => expect(screen.getByTestId('recommendation-accept')).toBeTruthy());
    expect(mockLinks.acceptRecommendation).not.toHaveBeenCalled();
    // Two display names and an expiry, and nothing that says who they are.
    expect(screen.getByText(/Ben thinks you should meet Ada/u)).toBeTruthy();

    await fireEvent.press(screen.getByTestId('recommendation-accept'));
    // `replace`, so Back does not land on a link that now reads as spent.
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/u/u-9'));
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it('offers a way in when the refusal is the session rather than the link', async () => {
    /*
     * The only one of the four ends with something to do about it, and the
     * feature's own front door: a friend's link opens the app on a phone that
     * is signed out more often than not. `next` carries the whole `/r?t=…`, so
     * the recipient comes back to an **unspent** link — reading never spends it.
     */
    mockLinks.readRecommendation.mockRejectedValueOnce(failure(401));
    await render(wrap(<RecommendationLinkScreen />));
    await waitFor(() => expect(screen.getByTestId('recommendation-sign-in')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('recommendation-sign-in'));
    expect(mockRouter.push).toHaveBeenCalledWith(
      `/(auth)/login?next=${encodeURIComponent(`/r?t=${TOKEN}`)}`,
    );

    // And not offered for a refusal signing in cannot fix.
    mockLinks.readRecommendation.mockRejectedValueOnce(failure(410, 'recommendation_expired'));
    const expired = await render(wrap(<RecommendationLinkScreen />));
    await waitFor(() =>
      expect(screen.getAllByTestId('recommendation-problem').length).toBeGreaterThan(0),
    );
    expect(screen.queryAllByTestId('recommendation-sign-in')).toHaveLength(0);
    await expired.unmount();
  });

  it('says "someone" rather than nothing when neither person has a name', async () => {
    // Registration writes `users.display_name` and no `profiles` row, so both
    // names are `null` for a real pair of people (q678).
    mockLinks.readRecommendation.mockResolvedValue({
      ...view,
      recommendedBy: null,
      subjectDisplayName: null,
    });
    await render(wrap(<RecommendationLinkScreen />));
    await waitFor(() =>
      expect(screen.getByText(/Someone thinks you should meet Someone/u)).toBeTruthy(),
    );
  });

  it('gives each of the three ends its own sentence, and the session its own', async () => {
    const cases: readonly [ApiError, RegExp][] = [
      [failure(404, 'recommendation_not_found'), /does not work/u],
      [failure(410, 'recommendation_expired'), /expired/u],
      [failure(409, 'recommendation_used'), /already opened/u],
      [failure(401), /Sign in/u],
    ];
    /* oxlint-disable no-await-in-loop -- one render per end, each torn down before the next */
    for (const [error, expected] of cases) {
      mockLinks.readRecommendation.mockRejectedValueOnce(error);
      const shown = await render(wrap(<RecommendationLinkScreen />));
      await waitFor(() =>
        expect(screen.getByTestId('recommendation-problem')).toHaveTextContent(expected),
      );
      await shown.unmount();
    }
    /* oxlint-enable no-await-in-loop */
  });
});

describe('the links you have sent', () => {
  it('shows what became of each one and never a link', async () => {
    mockLinks.sentRecommendations.mockResolvedValue([
      {
        id: 'r-1',
        subjectUserId: 'u-1',
        subjectDisplayName: 'Ada',
        createdAt: '2026-09-20T12:00:00.000Z',
        expiresAt: '2036-09-27T12:00:00.000Z',
        openedAt: '2026-09-21T12:00:00.000Z',
        acceptedAt: null,
        revokedAt: null,
      },
      {
        id: 'r-2',
        subjectUserId: 'u-2',
        subjectDisplayName: null,
        createdAt: '2026-09-20T12:00:00.000Z',
        expiresAt: '2036-09-27T12:00:00.000Z',
        openedAt: null,
        acceptedAt: '2026-09-22T12:00:00.000Z',
        revokedAt: null,
      },
    ]);
    mockLinks.revokeRecommendation.mockResolvedValue({});

    await render(wrap(<SentRecommendationsScreen />));
    await waitFor(() => expect(screen.getByTestId('recommendation-r-1')).toBeTruthy());
    expect(screen.getByTestId('recommendation-state-r-1')).toHaveTextContent('Read');
    expect(screen.getByTestId('recommendation-state-r-2')).toHaveTextContent('Answered');
    // Withdrawable until it is answered — and an answered one is not.
    expect(screen.getByTestId('recommendation-revoke-r-1')).toBeTruthy();
    expect(screen.queryByTestId('recommendation-revoke-r-2')).toBeNull();

    await fireEvent.press(screen.getByTestId('recommendation-revoke-r-1'));
    await waitFor(() => expect(mockLinks.revokeRecommendation).toHaveBeenCalledWith('r-1'));
  });
});
