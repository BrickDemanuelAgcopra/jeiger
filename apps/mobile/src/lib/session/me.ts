/**
 * The signed-in account's id, whether or not the session carries it (P73).
 *
 * A sign-in publishes the user with the tokens, but a **cold start** restores
 * the tokens from the keychain alone (`hydrateSession`: "the tokens come back
 * without a `user`"). Anything that needs the id after a relaunch — which chat
 * bubbles are mine, the owner of a verification selfie — would otherwise read
 * `null`. So: the session's user when present, else `GET /me/profile`, read
 * once per session and remembered in memory (never in storage: the keychain
 * holds tokens only).
 */

import { myProfile } from '../api/profile';
import { sessionState } from './session-store';

let cached: { token: string; id: string } | null = null;

export async function myUserId(): Promise<string | null> {
  const state = sessionState();
  if (state.status !== 'signed-in') return null;
  if (state.user !== null) return state.user.id;

  // Keyed by the refresh token, so a different account signing in never
  // inherits the previous one's id.
  const token = state.tokens?.refreshToken ?? '';
  if (cached !== null && cached.token === token) return cached.id;
  try {
    const profile = await myProfile();
    cached = { token, id: profile.userId };
    return profile.userId;
  } catch {
    return null;
  }
}
