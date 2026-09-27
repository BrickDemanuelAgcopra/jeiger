/**
 * The phone's dating API layer (P73): what a refusal becomes, what goes on the
 * wire, and what comes back parsed.
 *
 * `api` is replaced at the client module so every call is observable; the
 * errors are the real `ApiError`/`NetworkError`, because what is under test is
 * how this layer tells a pipeline refusal (a section) from a failure (thrown).
 */

import type { ErrorEnvelope } from '@jeiger/contracts';

const mockApi = jest.fn();
// The native module is absent under Jest; a stand-in `Blob` records the URI it was built for.
jest.mock('expo-file-system', () => ({
  File: class ExpoFileStandIn extends Blob {
    static readonly made: string[] = [];
    constructor(uri: string) {
      super(['bytes']);
      ExpoFileStandIn.made.push(uri);
    }
  },
}));
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, api: (...args: unknown[]) => mockApi(...args), apiVoid: jest.fn() };
});

import { ApiError, NetworkError } from '@/lib/api/client';
import {
  candidates,
  isRefused,
  personCards,
  photoUrlOf,
  refusalOf,
  swipe,
  userReportReasons,
} from '@/lib/api/dating';
import { flagPlatform, myFlagsOf } from '@/lib/api/flags';
import { uploadForm } from '@/lib/api/media';
import { contactsOf } from '@/components/events/ShareDatePanel';

const USER = '9a111111-0000-4000-8000-000000000001';

function refusal(status: number, reason?: string, details: Record<string, unknown> = {}) {
  const envelope: ErrorEnvelope = {
    code: status === 503 ? 'unavailable' : 'forbidden',
    message: 'Refused.',
    fieldErrors: [],
    details: reason === undefined ? details : { reason, ...details },
  } as ErrorEnvelope;
  return new ApiError(status, envelope);
}

beforeEach(() => mockApi.mockReset());

describe('reads', () => {
  it('turns a pipeline refusal into a section that keeps its step', async () => {
    mockApi.mockRejectedValueOnce(refusal(403, 'mode'));
    const page = await candidates();
    expect(isRefused(page)).toBe(true);
    expect(page).toMatchObject({ refused: true, status: 403, reason: 'mode' });
  });

  it('answers a 404 as a missing section, and throws what is not a refusal', async () => {
    mockApi.mockRejectedValueOnce(
      new ApiError(404, { code: 'not_found', message: '', fieldErrors: [] } as ErrorEnvelope),
    );
    await expect(candidates()).resolves.toBeNull();
    mockApi.mockRejectedValueOnce(
      new ApiError(500, { code: 'internal_error', message: 'x', fieldErrors: [] } as ErrorEnvelope),
    );
    await expect(candidates()).rejects.toBeInstanceOf(ApiError);
  });

  it('asks for the page with its cursor, and parses with the contracts schema', async () => {
    mockApi.mockResolvedValueOnce({ items: [], nextCursor: null, reason: null });
    await candidates('abc');
    const [request, schema] = mockApi.mock.calls[0] as [
      { path: string },
      { safeParse: (v: unknown) => { success: boolean } },
    ];
    expect(request.path).toBe('/me/dating/candidates?limit=10&cursor=abc');
    // `.strict()` — an invented field is a shape this app does not recognise.
    expect(schema.safeParse({ items: [], nextCursor: null, reason: null, extra: 1 }).success).toBe(
      false,
    );
  });
});

describe('writes', () => {
  it('posts a swipe as the strict contracts body', async () => {
    mockApi.mockResolvedValueOnce({});
    await swipe(USER, 'like');
    expect(mockApi.mock.calls[0]?.[0]).toEqual({
      method: 'POST',
      path: '/me/dating/swipes',
      body: { targetId: USER, action: 'like' },
    });
  });

  it('reports a refusal by its step and keeps a quota’s reset', () => {
    const quota = refusalOf(refusal(403, 'quota', { resetsAt: '2026-09-19T00:00:00.000Z' }), 'x');
    expect(quota).toEqual({
      code: 'quota',
      message: 'Refused.',
      resetsAt: '2026-09-19T00:00:00.000Z',
    });
    expect(refusalOf(refusal(422, 'review_warn'), 'x').code).toBe('review_warn');
    expect(refusalOf(new NetworkError(), 'x').code).toBe('network');
    expect(refusalOf(new Error('boom'), 'Fallback.')).toEqual({
      code: 'unknown',
      message: 'Fallback.',
      resetsAt: undefined,
    });
  });
});

/** A gallery item, reduced to what `photoUrlOf` reads. */
const media = (status: string, variants: Record<string, { url?: string; signedUrl?: string }>) => ({
  kind: 'image',
  status,
  variants,
});

describe('cards', () => {
  it('takes the first approved image, preferring the medium rung', () => {
    expect(
      photoUrlOf([
        media('pending', { medium: { url: 'https://cdn.example/pending.webp' } }),
        media('approved', {
          thumb: { url: 'https://cdn.example/t.webp' },
          medium: { url: 'https://cdn.example/m.webp' },
        }),
      ] as never),
    ).toBe('https://cdn.example/m.webp');
    expect(photoUrlOf([])).toBeNull();
  });

  it('leaves out somebody whose profile will not resolve', async () => {
    mockApi.mockImplementation(async (request: { path: string }) => {
      if (request.path.startsWith('/galleries/')) return [];
      if (request.path.endsWith('gone'))
        throw new ApiError(404, {
          code: 'not_found',
          message: '',
          fieldErrors: [],
        } as ErrorEnvelope);
      return {
        userId: USER,
        displayName: 'Alice',
        bio: null,
        badges: [{ badgeKey: 'photo_verified', label: 'Photo verified' }],
        fields: [
          { fieldKey: 'opening_moves', value: [{ prompt: 'Best taco?', message: 'Tell me.' }] },
        ],
      };
    });
    const cards = await personCards([{ userId: USER }, { userId: 'gone' }]);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      name: 'Alice',
      verified: true,
      openingMoves: [{ prompt: 'Best taco?', message: 'Tell me.' }],
    });
  });

  it('offers no report reasons rather than failing the unmatch sheet', async () => {
    mockApi.mockRejectedValueOnce(new NetworkError());
    await expect(userReportReasons()).resolves.toEqual([]);
  });
});

describe('flags', () => {
  it('asks with the platform and treats anything unresolved as off', async () => {
    mockApi.mockResolvedValueOnce({ flags: { chat_gifs: true, voice_notes: false } });
    await expect(myFlagsOf(['chat_gifs', 'voice_notes', 'question_game'])).resolves.toEqual({
      chat_gifs: true,
      voice_notes: false,
      question_game: false,
    });
    expect((mockApi.mock.calls[0] as [{ path: string }])[0].path).toMatch(
      /^\/flags\/evaluate\?platform=(ios|android)$/u,
    );
    mockApi.mockRejectedValueOnce(new NetworkError());
    await expect(myFlagsOf(['chat_gifs'])).resolves.toEqual({ chat_gifs: false });
  });

  it('names a phone as ios or android, never web', () => {
    expect(flagPlatform('ios')).toBe('ios');
    expect(flagPlatform('android')).toBe('android');
    expect(flagPlatform('web')).toBe('android');
  });
});

describe('uploads and contacts', () => {
  it('builds a voice upload as conversation media with the voice purpose', () => {
    const form = uploadForm(
      { uri: 'file:///tmp/voice.m4a', ownerType: 'conversation', ownerId: USER, purpose: 'voice' },
      () => new Blob(['voice']),
    );
    // React Native's `FormData` lists parts with `getParts()`; the test runs on
    // Node's, which has `keys()`. The field order is what either would send.
    const shaped = form as unknown as {
      getParts?: () => { fieldName: string }[];
      keys?: () => Iterable<string>;
    };
    const names =
      shaped.getParts === undefined
        ? [...(shaped.keys?.() ?? [])]
        : shaped.getParts().map((part) => part.fieldName);
    expect(names).toEqual(['ownerType', 'ownerId', 'purpose', 'file']);
  });

  /*
   * TASK-094f: Expo SDK 57's global `fetch` encodes a file part only if it is a
   * `Blob` or has `bytes()`; React Native's `{ uri, name, type }` literal is
   * refused on the phone before any request leaves it ("Unsupported
   * FormDataPart implementation"), which is how every upload had failed on a
   * device. So the part must be what the factory made — an `expo-file-system`
   * `File` by default — and never a plain object carrying a `uri`.
   */
  it('sends the file as a File for its URI, never React Native’s { uri } literal', () => {
    const made: string[] = [];
    const form = uploadForm(
      { uri: 'file:///cache/Camera/job.jpg', ownerType: 'service_project', ownerId: USER },
      (uri) => {
        made.push(uri);
        return new Blob(['jpeg']);
      },
    );
    expect(made).toEqual(['file:///cache/Camera/job.jpg']);
    const part = (form as unknown as { get?: (name: string) => unknown }).get?.('file');
    expect(part).toBeInstanceOf(Blob);
    expect(part).not.toHaveProperty('uri');
  });

  it('builds the default part with expo-file-system’s File', () => {
    const form = uploadForm({
      uri: 'file:///cache/a.jpg',
      ownerType: 'verification',
      ownerId: USER,
    });
    const part = (form as unknown as { get?: (name: string) => unknown }).get?.('file');
    // Node's `FormData` re-wraps any Blob as its own File, so the part is
    // asserted as a Blob and the stand-in by what it was built from.
    expect(part).toBeInstanceOf(Blob);
    const { File } = jest.requireMock<{ File: { made: string[] } }>('expo-file-system');
    expect(File.made).toEqual(['file:///cache/a.jpg']);
  });

  it('turns share-date rows into addresses and numbers, dropping empty rows', () => {
    expect(
      contactsOf([
        { name: 'Mum', value: 'mum@example.com' },
        { name: '', value: '' },
        { name: 'Sam', value: '+447700900123' },
      ]),
    ).toEqual([
      { name: 'Mum', email: 'mum@example.com' },
      { name: 'Sam', phone: '+447700900123' },
    ]);
  });
});
