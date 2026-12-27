/**
 * Signing in with Google, Apple or Facebook (`AUTH-1`, TASK-306).
 *
 * The provider returns to the website, the only address registered with it, and
 * the website hands the answer to `jeiger://auth`. Another app on the phone may
 * claim that link too, so the answer is worth nothing alone: this app starts
 * with the hash of a secret and finishes with the secret, which never leaves
 * this function until the API asks for it.
 *
 * ## `openAuthSessionAsync`, not a `WebView`
 *
 * Google refuses an embedded WebView outright, and an embedded browser is also
 * the version where this app could read the user's password at the provider. The
 * auth session hands the flow to Safari/Chrome Custom Tabs, which shares the
 * system cookie jar, so somebody already signed in to Google types nothing.
 */

import * as Crypto from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';
import { OAUTH_APP_RETURN_URL, type LoginResult, type OauthProvider } from '@jeiger/contracts';

import { completeOauth, startOauth } from './api/identity';

const SECRET_BYTES = 32;

/** @returns the session or second-factor challenge, or `null` when they backed out. */
export async function signInWithProvider(provider: OauthProvider): Promise<LoginResult | null> {
  const appVerifier = [...Crypto.getRandomBytes(SECRET_BYTES)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, appVerifier, {
    encoding: Crypto.CryptoEncoding.HEX,
  });

  const start = await startOauth(provider, digest.toLowerCase());
  const outcome = await WebBrowser.openAuthSessionAsync(
    start.authorizationUrl,
    OAUTH_APP_RETURN_URL,
  );
  if (outcome.type !== 'success') return null;

  const answer = new URL(outcome.url).searchParams;
  // Cancel on the provider's own screen.
  if (answer.get('error') === 'access_denied') return null;

  const code = answer.get('code');
  // Another flow's answer, or one planted by a link: not what was asked for.
  if (code === null || answer.get('state') !== start.state) {
    throw new Error('the provider’s answer does not belong to this sign-in');
  }

  const iss = answer.get('iss');
  return completeOauth(provider, {
    code,
    state: start.state,
    appVerifier,
    ...(iss === null ? {} : { iss }),
  });
}
