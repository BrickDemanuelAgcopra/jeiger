/**
 * The only module in `apps/mobile` that touches the device keychain.
 *
 * CLAUDE.md, Mobile: *"Tokens/PII only in `expo-secure-store` /
 * `react-native-keychain`, never `AsyncStorage`."* Two rules enforce that, and
 * they catch different mistakes:
 *
 * - `.oxlintrc.json`'s `no-restricted-imports` refuses AsyncStorage under any
 *   import path, so the wrong store cannot be reached at all.
 * - `scripts/check-native-rules.mjs` refuses `expo-secure-store` in any file
 *   but this one, so the *right* store has one caller. That second rule is the
 *   one worth the trouble: an import rule cannot stop a screen from reading the
 *   access token into component state and logging it, and one importer means
 *   one place to audit.
 *
 * ## What is stored, and what deliberately is not
 *
 * Three entries: the access token, the refresh token, and whether the owner
 * asked for a biometric lock. Nothing else — no profile, no email, no cached
 * feed. A device holds credentials; everything else is a request away, and a
 * copy on disk is a copy in a backup.
 *
 * P63 added two more kinds of entry, both through this module because it is
 * the one importer:
 *
 * - **A sealed Rock-Paper-Scissors pick** (`jeiger.v1.rps.<game>.<cycle>`):
 *   the pick and nonce behind a commit, which must survive until the reveal —
 *   up to `rps.cycle_minutes` — and which P12b's design layer refused to hold
 *   ("it belongs to the client app's secure storage"). Not a credential, but
 *   the one thing an opponent who could read the phone would want, and the
 *   keychain is the store this app already audits. `lib/game/nonce-store.ts`
 *   is its only caller.
 * - **A viewer preference** (`jeiger.v1.pref.<name>`): mute and the 2D-arena
 *   choice. Not secret, and small; they live here rather than in a second
 *   store because the alternative this app allows itself is none (no
 *   `AsyncStorage`), and a preference that vanished on every cold start would
 *   be no preference at all.
 *
 * TASK-106s added one more:
 *
 * - **The affiliate clicks kept until sign-in** (`jeiger.v1.affiliate_clicks`):
 *   the ids `POST /affiliate-clicks` answered, each until its own window
 *   closes, in contracts' kept-clicks format (the web's `HttpOnly` cookie, kept
 *   here instead). A click id claims a partner's commission for whoever signs
 *   in next, so it is not left where any other code can read it.
 *   `lib/affiliate-clicks.ts` is its only caller.
 *
 * ## `WHEN_UNLOCKED_THIS_DEVICE_ONLY`, and why both halves matter
 *
 * `WHEN_UNLOCKED` keeps the entry unreadable while the handset is locked, which
 * is what stops a token being lifted from a powered-off phone. `THIS_DEVICE_ONLY`
 * keeps it out of the iCloud keychain, so restoring a backup onto a second
 * handset does not restore a live session onto it — and a session is bound to a
 * device server-side (PDD §15), so a synced token would be refused anyway and
 * the user would see a mysterious sign-out instead of a clean one.
 *
 * `requireAuthentication` is deliberately **not** set. It would put a biometric
 * prompt in front of every token read, which is every API call — including the
 * background ones — and iOS answers a prompt that cannot be shown with a
 * failure, so the app would sign itself out whenever it refreshed while
 * backgrounded. The biometric gate is a screen (`src/lib/biometrics.ts`), asked
 * once at unlock, which is what `AUTH-4`'s "biometrics fall back to device
 * passcode" describes.
 *
 * ## Every read can fail, and a failure means "signed out"
 *
 * The keychain throws when the device is locked, when the entry was written by
 * a previous install with a different key, and on a simulator whose keychain has
 * been reset. All three mean the same thing to this app — there is no usable
 * session — so a read resolves to `null` rather than propagating. A write
 * failure is different and does propagate: telling a user they are signed in
 * when nothing was stored produces a session that vanishes on the next cold
 * start, with nothing to explain it.
 */

import * as SecureStore from 'expo-secure-store';

/**
 * Keys, versioned.
 *
 * The `v1` is what makes a format change safe: bumping it strands the old
 * entries rather than requiring every installed copy of the app to migrate a
 * value it cannot read. The same reasoning as the Redis key prefixes in
 * `apps/api`'s `notification.constants.ts`.
 */
const KEYS = {
  accessToken: 'jeiger.v1.access_token',
  refreshToken: 'jeiger.v1.refresh_token',
  biometricLock: 'jeiger.v1.biometric_lock',
  /** SecureStore keys allow `[A-Za-z0-9._-]`, which a UUID and an integer satisfy. */
  sealedPick: (gameId: string, cycleNo: number): string =>
    `jeiger.v1.rps.${gameId}.${String(cycleNo)}`,
  preference: (name: string): string => `jeiger.v1.pref.${name}`,
  roomSeat: (gameId: string): string => `jeiger.v1.rps_seat.${gameId}`,
  affiliateClicks: 'jeiger.v1.affiliate_clicks',
  /** TASK-248 (q1402): a tournament's scores queued on this phone. */
  offlineScores: (tournamentId: string): string => `jeiger.v1.trn_offline.${tournamentId}`,
} as const;

/**
 * The options every write uses. See the header for why these two and not
 * `requireAuthentication`.
 */
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/** What a signed-in device holds. */
export interface StoredSession {
  readonly accessToken: string;
  readonly refreshToken: string;
}

async function read(key: string): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(key, OPTIONS);
  } catch {
    // A locked device, a reset keychain, an entry from a previous signing
    // identity. All three mean "no session" — see the header.
    return null;
  }
}

async function write(key: string, value: string): Promise<void> {
  // Deliberately unguarded: a swallowed write failure is a session that
  // disappears on the next cold start with nothing to explain it.
  await SecureStore.setItemAsync(key, value, OPTIONS);
}

async function remove(key: string): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(key, OPTIONS);
  } catch {
    // Clearing is best-effort on purpose: a sign-out must complete even if the
    // keychain is unavailable, and the server-side revocation is what actually
    // ends the session (`DELETE /auth/logout` revokes the whole family).
  }
}

/** The stored pair, or `null` when this device has no session. */
export async function loadSession(): Promise<StoredSession | null> {
  const [accessToken, refreshToken] = await Promise.all([
    read(KEYS.accessToken),
    read(KEYS.refreshToken),
  ]);

  // Both or neither. A refresh token with no access token is recoverable, but
  // an access token with no refresh token is a session that dies silently in
  // fifteen minutes — so it is treated as no session and the user signs in once
  // rather than being signed out mid-task.
  if (accessToken === null || refreshToken === null) return null;
  return { accessToken, refreshToken };
}

/** Store a freshly issued pair. */
export async function saveSession(session: StoredSession): Promise<void> {
  await Promise.all([
    write(KEYS.accessToken, session.accessToken),
    write(KEYS.refreshToken, session.refreshToken),
  ]);
}

/**
 * Replace the access token after a refresh.
 *
 * A separate function from {@link saveSession} because rotation writes *both*
 * — `identity` rotates the refresh token on every use and revokes the family
 * when one is presented twice (CLAUDE.md, Identity) — so a helper that wrote
 * only the access token would leave the old refresh token in place and get the
 * whole family revoked on the next refresh.
 */
export async function saveRotatedSession(session: StoredSession): Promise<void> {
  await saveSession(session);
}

/** Forget this device's session. */
export async function clearSession(): Promise<void> {
  await Promise.all([remove(KEYS.accessToken), remove(KEYS.refreshToken)]);
}

/** Whether the owner asked for the app to be locked behind biometrics. */
export async function loadBiometricLock(): Promise<boolean> {
  return (await read(KEYS.biometricLock)) === 'on';
}

/** Turn the biometric lock on or off. */
export async function saveBiometricLock(enabled: boolean): Promise<void> {
  if (enabled) {
    await write(KEYS.biometricLock, 'on');
    return;
  }
  await remove(KEYS.biometricLock);
}

/** The sealed pick for one cycle, as the JSON `nonce-store.ts` wrote, or `null`. */
export async function loadSealedPick(gameId: string, cycleNo: number): Promise<string | null> {
  return read(KEYS.sealedPick(gameId, cycleNo));
}

/**
 * Hold a sealed pick until its reveal.
 *
 * Unlike a session write this one is **guarded**: the in-memory copy carries
 * the normal case, and a keychain that refuses (a locked device mid-cycle)
 * must not turn a commit that the server already accepted into an error.
 */
export async function saveSealedPick(gameId: string, cycleNo: number, json: string): Promise<void> {
  try {
    await write(KEYS.sealedPick(gameId, cycleNo), json);
  } catch {
    // The memory copy still reveals; only a cold start inside the window is lost.
  }
}

/** Drop a sealed pick once the reveal is accepted (or the pick was refused). */
export async function forgetSealedPick(gameId: string, cycleNo: number): Promise<void> {
  await remove(KEYS.sealedPick(gameId, cycleNo));
}

/**
 * The room's reconnection token for one game, or `null` (PRD §12 q458).
 *
 * The room holds a dropped seat for its reconnection window and refuses a new
 * session for it, so a phone the OS killed mid-match came back as a stranger
 * to its own seat for up to five minutes. The SDK's token is what reclaims the
 * seat — it is the whole credential for it, which is why it lives here rather
 * than in `AsyncStorage` — and it is removed when the room ends or is left.
 */
export async function loadRoomSeat(gameId: string): Promise<string | null> {
  try {
    return await read(KEYS.roomSeat(gameId));
  } catch {
    return null;
  }
}

/** Guarded like a sealed pick: a keychain that refuses costs only a cold start. */
export async function saveRoomSeat(gameId: string, token: string): Promise<void> {
  try {
    await write(KEYS.roomSeat(gameId), token);
  } catch {
    // Only a relaunch inside the reconnection window is lost.
  }
}

export async function forgetRoomSeat(gameId: string): Promise<void> {
  try {
    await remove(KEYS.roomSeat(gameId));
  } catch {
    // An entry that outlives its room is refused by the server and then removed.
  }
}

/** TASK-248 (q1402): a tournament's queued scores as stored (JSON), or `null` when none. */
export async function loadOfflineScores(tournamentId: string): Promise<string | null> {
  try {
    return await read(KEYS.offlineScores(tournamentId));
  } catch {
    return null;
  }
}

/**
 * Keep a tournament's queued scores; `null` forgets them. A keychain that
 * refuses loses the queue on this phone only: nothing was sent, and the player
 * can enter the score again.
 */
export async function saveOfflineScores(tournamentId: string, value: string | null): Promise<void> {
  try {
    if (value === null) await remove(KEYS.offlineScores(tournamentId));
    else await write(KEYS.offlineScores(tournamentId), value);
  } catch {
    // See above.
  }
}

/** The kept affiliate clicks as stored (contracts' format), or `null` when none. */
export async function loadAffiliateClicks(): Promise<string | null> {
  return read(KEYS.affiliateClicks);
}

/**
 * Keep the affiliate clicks; `null` forgets them. Guarded like a sealed pick: a
 * keychain that refuses costs a partner one click's credit, never the link
 * opening or a sign-in finishing.
 */
export async function saveAffiliateClicks(value: string | null): Promise<void> {
  try {
    if (value === null) await remove(KEYS.affiliateClicks);
    else await write(KEYS.affiliateClicks, value);
  } catch {
    // The click stays recorded on the API; only its claim is lost.
  }
}

/** A remembered viewer preference, or `null` when never set. */
export async function loadPreference(name: string): Promise<string | null> {
  return read(KEYS.preference(name));
}

/** Remember a viewer preference; `null` forgets it. Best-effort, like a sign-out. */
export async function savePreference(name: string, value: string | null): Promise<void> {
  try {
    if (value === null) await remove(KEYS.preference(name));
    else await write(KEYS.preference(name), value);
  } catch {
    // A preference that did not persist is the default again next time.
  }
}

/**
 * Whether this platform has a keychain at all.
 *
 * False on web, where `expo-secure-store` has no implementation. The app does
 * not target web — there is no `react-native-web` in its dependencies — but a
 * test runner and Expo Go's web preview both load this module, and a hard
 * failure there would be a crash rather than a sign-in screen.
 */
export async function isSecureStoreAvailable(): Promise<boolean> {
  try {
    return await SecureStore.isAvailableAsync();
  } catch {
    return false;
  }
}
