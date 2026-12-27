/**
 * TASK-306 · signing in with Google on the phone.
 *
 * - The provider list is read in the shape the API sends it.
 * - The flow starts with the hash of a secret and finishes with the secret, the
 *   code and the issuer; no redirect address is sent, which the API refuses.
 * - Backing out is not an error; an answer to another flow is never redeemed.
 */

const mockCredential = jest.fn();
jest.mock('@/lib/api/client', () => ({
  api: jest.fn(),
  apiVoid: jest.fn(),
  apiCredentialVoid: jest.fn(),
  apiCredential: (...a: unknown[]) => mockCredential(...a),
}));
const mockOpen = jest.fn();
jest.mock('expo-web-browser', () => ({
  openAuthSessionAsync: (...a: unknown[]) => mockOpen(...a),
}));
jest.mock('expo-crypto', () => {
  const { createHash } = jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    CryptoEncoding: { HEX: 'hex' },
    getRandomBytes: (count: number) => new Uint8Array(count).fill(7),
    digestStringAsync: async (_algorithm: string, text: string) =>
      createHash('sha256').update(text).digest('hex'),
  };
});

import { createHash } from 'node:crypto';

import { OauthCallbackRequestSchema, OauthStartRequestSchema } from '@jeiger/contracts';

import { oauthProviders } from '@/lib/api/identity';
import { signInWithProvider } from '@/lib/oauth';

interface Sent {
  readonly path: string;
  readonly body: Record<string, unknown>;
}
const sent = (index: number): Sent => mockCredential.mock.calls[index]?.[0] as Sent;

beforeEach(() => {
  mockCredential.mockReset();
  mockOpen.mockReset();
  mockCredential
    .mockResolvedValueOnce({ authorizationUrl: 'https://g.test/a', state: 'app.s', expiresAt: '' })
    .mockResolvedValueOnce({ user: {}, tokens: {} });
});

describe('signInWithProvider', () => {
  it('finishes with the secret behind the hash it started with', async () => {
    mockOpen.mockResolvedValue({
      type: 'success',
      url: 'jeiger://auth?code=c%2F1&state=app.s&iss=https%3A%2F%2Faccounts.google.com',
    });
    expect(await signInWithProvider('google')).toEqual({ user: {}, tokens: {} });

    const start = OauthStartRequestSchema.parse(sent(0).body);
    const done = OauthCallbackRequestSchema.parse(sent(1).body);
    expect(mockOpen).toHaveBeenCalledWith('https://g.test/a', 'jeiger://auth');
    expect(done).toMatchObject({
      code: 'c/1',
      state: 'app.s',
      iss: 'https://accounts.google.com',
    });
    expect(createHash('sha256').update(String(done.appVerifier)).digest('hex')).toBe(
      start.appChallenge,
    );
  });

  it.each([
    ['closing the browser', { type: 'cancel' }],
    [
      'cancelling at the provider',
      { type: 'success', url: 'jeiger://auth?state=app.s&error=access_denied' },
    ],
  ])('treats %s as a change of mind', async (_name, outcome) => {
    mockOpen.mockResolvedValue(outcome);
    expect(await signInWithProvider('google')).toBeNull();
    expect(mockCredential).toHaveBeenCalledTimes(1);
  });

  it.each(['jeiger://auth?code=c&state=app.other', 'jeiger://auth?state=app.s'])(
    'never redeems %s',
    async (url) => {
      mockOpen.mockResolvedValue({ type: 'success', url });
      await expect(signInWithProvider('google')).rejects.toThrow();
      expect(mockCredential).toHaveBeenCalledTimes(1);
    },
  );
});

it('reads the provider list as the API sends it, and leaves out one it cannot name', async () => {
  mockCredential.mockReset();
  mockCredential.mockImplementation(
    async (_request: unknown, schema: { parse: (v: unknown) => unknown }) =>
      schema.parse({ providers: ['google', 'myspace'] }),
  );
  expect(await oauthProviders()).toEqual(['google']);
});
