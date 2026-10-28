/**
 * Whether the API is reachable, and a unique identity per run.
 *
 * ## Skipping is the honest failure, not a green tick
 *
 * `auth.spec.ts` needs `apps/api` and a real PostgreSQL. When they are not
 * running it **skips with a message naming what to start**, rather than
 * mocking the API — a mock would prove the forms post and nothing about whether
 * the cookies this app sets are the ones the API issued, which is the whole
 * subject of the criterion.
 *
 * A skipped run is visible in the report. A mocked one looks like a pass.
 */

import { setTimeout as wait } from 'node:timers/promises';

/** Where `apps/api` is expected to be. Matches `apps/web/.env.example`. */
export const API_URL = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';

/**
 * The API mounts everything under `/api/v1` — URI versioning (CLAUDE.md).
 *
 * Getting this path wrong is silent: the probe 404s, `apiIsUp` answers false,
 * and the whole spec skips while looking like it ran. It did, on the first
 * attempt.
 */
const READY_PROBE = `${API_URL}/api/v1/health/ready`;

export const API_REQUIRED =
  `This spec needs apps/api and its stores. Start them with:\n` +
  `  pnpm infra:up\n` +
  `  pnpm --filter api db:migrate && pnpm --filter api db:seed\n` +
  `  pnpm --filter api start\n` +
  `Expected the API's readiness probe at ${READY_PROBE}.`;

/**
 * The game server's liveness probe (P62). `NEXT_PUBLIC_COLYSEUS_URL` is the
 * socket endpoint; Colyseus answers HTTP on the same port.
 */
const GAME_PROBE = `${(process.env['NEXT_PUBLIC_COLYSEUS_URL'] ?? 'ws://localhost:2567')
  .replace(/^wss:/u, 'https:')
  .replace(/^ws:/u, 'http:')}/health/live`;

export const GAME_SERVER_REQUIRED =
  `This spec joins a real Colyseus room. Start the game server with:
` +
  `  cp apps/game/.env.example apps/game/.env
` +
  `  pnpm --filter @jeiger/game build && pnpm --filter @jeiger/game start
` +
  `Expected its liveness probe at ${GAME_PROBE}.`;

/** True when the game server answers its liveness probe. */
export async function gameServerIsUp(): Promise<boolean> {
  try {
    const response = await fetch(GAME_PROBE, { signal: AbortSignal.timeout(3_000) });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * True when the API answers its readiness probe.
 *
 * Asks up to five times, a second apart, while the API is listening but not
 * ready: on a busy CI runner one Cassandra ping can run past Terminus's 2 s
 * budget and fail a single probe, and a spec whose `beforeAll` read that one
 * `false` skipped itself (CI run 38455155756, business 3/3). Nothing listening
 * is an answer at once, so a local run without the stack still skips quickly.
 */
export async function apiIsUp(): Promise<boolean> {
  return probeReady(5);
}

async function probeReady(attemptsLeft: number): Promise<boolean> {
  try {
    const response = await fetch(READY_PROBE, { signal: AbortSignal.timeout(3_000) });
    if (response.ok || attemptsLeft <= 1) return response.ok;
  } catch (error) {
    if (attemptsLeft <= 1 || isRefused(error)) return false;
  }
  await wait(1_000);
  return probeReady(attemptsLeft - 1);
}

function isRefused(error: unknown): boolean {
  const cause: unknown = error instanceof Error ? error.cause : undefined;
  return (
    typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ECONNREFUSED'
  );
}

/**
 * A fresh identity for one test.
 *
 * Unique per call because registration is idempotent in the sense that a second
 * attempt with the same address *fails* — and a suite that reused an address
 * would pass once and then fail forever on the same machine.
 *
 * `@example.test` is a reserved TLD, so a stray email can never be delivered to
 * a real person.
 */
export function freshAccount(): { email: string; password: string; displayName: string } {
  const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

  return {
    email: `p28-${unique}@example.test`,
    // Long and mixed, so it satisfies any `security.password_min_length` a
    // deployment has set without the test knowing the number.
    password: `Jeiger-P28-${unique}-Aa1!`,
    // The whole of `unique`, not its first six characters (P75, PRD §12 q438).
    // Those are the high digits of a base-36 millisecond clock and change only
    // every 1,296 ms, so two accounts registered in the same second shared a
    // display name — and `userIdByDisplayName` returned either of them. That is
    // `events.spec.ts`'s "exactly two people": the invitee was linked to the
    // organizer's own account, whom the server rightly does not count as a
    // participant. `apps/admin`'s fixture learned this at P32.
    displayName: `P28 ${unique}`,
  };
}

/**
 * Register an account through the real form and land signed in.
 *
 * Through the form rather than through `POST /api/auth/register` directly,
 * because every mutating BFF route checks CSRF and a `request` fixture carries
 * the cookie but not the `x-jeiger-csrf` header the double-submit needs. The
 * form submits the hidden field instead, which is exactly why that field
 * exists — and it means this helper exercises the same path a person does.
 *
 * The generous timeout is the Argon2id hash, which is deliberately expensive:
 * `CREDENTIAL_TIMEOUT_MS` in `api-client.ts` records the same number and the
 * same reason.
 */
export async function registerThroughForm(
  page: import('@playwright/test').Page,
  account: { email: string; password: string; displayName: string },
): Promise<void> {
  await page.goto('/register');
  await page.getByLabel(/display name/iu).fill(account.displayName);
  await page.getByLabel(/email/iu).fill(account.email);
  await page.getByLabel(/^password/iu).fill(account.password);
  await page.getByRole('button', { name: /create account/iu }).click();

  // Registration signs the account in and sends it to verification.
  await page.waitForURL(/\/verify-email/u, { timeout: 60_000 });
}

/**
 * Wait until React has hydrated the node `selector` names (TASK-108g).
 *
 * Server-rendered text is visible before hydration, so a spec that acts on
 * sight can press a button React does not own yet (nothing is submitted) or
 * leave before an effect ran (nothing is recorded); on a two-core CI runner
 * both happened. Hydration tags every node it adopts with a `__reactFiber$…`
 * key, which is the one signal that means "React owns this now" — an idle
 * network did not.
 */
export async function hydrated(
  page: import('@playwright/test').Page,
  selector: string,
): Promise<void> {
  await page.waitForFunction((css) => {
    const node = document.querySelector(css);
    return node !== null && Object.keys(node).some((key) => key.startsWith('__reactFiber$'));
  }, selector);
  // Adopted is not the same as its effects having run: React may run a
  // hydration commit's `useEffect`s in a later task, and the beacon spec left
  // 0.3 s after the key appeared with the view never queued. A frame and then
  // a task lets those run first.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => setTimeout(resolve, 0));
      }),
  );
}

/**
 * Somebody else's Wishlist holding one product, shared by link (P94d · `COL-2`).
 *
 * Through the API as the owner's taps would do it: register, find the default
 * Wishlist, save the product, mint the share link. Sharing makes a private list
 * `unlisted` — the case the share page must read **by slug**, because an
 * unlisted list is not readable by its id.
 */
export async function sharedWishlistThroughApi(
  productId: string,
): Promise<{ readonly shareSlug: string; readonly itemId: string; readonly collectionId: string }> {
  const account = freshAccount();
  const call = async <T>(path: string, init: RequestInit & { token?: string } = {}): Promise<T> => {
    const response = await fetch(`${API_URL}/api/v1${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        ...(init.token === undefined ? {} : { authorization: `Bearer ${init.token}` }),
      },
    });
    if (!response.ok) throw new Error(`${path} → ${String(response.status)}`);
    return (await response.json()) as T;
  };
  const session = await call<{ tokens: { accessToken: string } }>('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: account.email, password: account.password }),
  });
  const token = session.tokens.accessToken;
  const lists = await call<{ items: { id: string; kind: string }[] }>('/collections', { token });
  const wishlist = lists.items.find((list) => list.kind === 'wishlist');
  if (wishlist === undefined) throw new Error('The new account has no Wishlist.');
  const item = await call<{ id: string }>(`/collections/${wishlist.id}/items`, {
    method: 'POST',
    token,
    body: JSON.stringify({ entityType: 'product', entityId: productId }),
  });
  const shared = await call<{ shareSlug: string | null; visibility: string }>(
    `/collections/${wishlist.id}/share`,
    { method: 'POST', token },
  );
  if (shared.shareSlug === null) throw new Error('Sharing minted no link.');
  return { shareSlug: shared.shareSlug, itemId: item.id, collectionId: wishlist.id };
}
