/**
 * The entitlement client SDK — PDD §6's "client SDK call that returns the same
 * `Decision` for UI gating (show upgrade prompt vs hide)".
 *
 * PRD §5.3 states the rule this file exists to make easy to follow:
 *
 * > Clients ask `can(user, "event.create.date")`, never `if (plan ===
 * > "premium")`.
 *
 * So every JEIGER surface — `apps/web`'s server components, `apps/business`,
 * `apps/admin`, `apps/mobile` — gates on `GET /me/can`, and the API gates the
 * mutation on the *same* pipeline behind `@Requires()`. The two cannot disagree
 * because there is only one resolver, and this SDK is deliberately thin: it
 * calls that endpoint and shapes the answer, and contains no policy of its own.
 *
 * ## Why it takes `fetch` as a parameter
 *
 * `@jeiger/contracts` ships "schemas, keys and pure helpers only. No HTTP
 * client, no database access, no environment reads" (see `index.ts`). A client
 * that imported one would put a transport into a package four apps and a game
 * server depend on. Instead the caller supplies the fetch it already has —
 * Next.js's instrumented `fetch`, React Native's, a test's stub — and the SDK
 * stays a pure function of it. That is also what makes the tests below run with
 * no network at all.
 *
 * ## Three behaviours, and each is there for a screen
 *
 * **It batches.** A masonry card asks about `gift.send`, `event.create.date`
 * and `rps.challenge`; a dashboard asks about a dozen keys. `canAll` sends one
 * request for all of them, and `can` for a single key goes through the same
 * path, so a screen that calls `can` in a loop still makes one request per
 * microtask tick rather than one per key.
 *
 * **It coalesces.** Two components mounting in the same tick and asking for
 * overlapping keys share one in-flight request. Without this, a page with
 * twenty gated controls is twenty round trips on first paint.
 *
 * **It memoises for a bounded time.** `ttlMs` defaults to 30 seconds — half the
 * server's own 60-second entitlement cache, so the client is never the stale
 * half of the pair. `invalidate()` clears it, which is what a surface calls
 * after a purchase completes rather than waiting for the TTL.
 *
 * ## `gate()` is the whole point
 *
 * A `Decision` carries *why*, and the three deny reasons a user can do
 * something about are not the same as the three they cannot:
 *
 * - `plan` and `quota` → **upgrade**: render the control with a prompt. The
 *   user can reach the capability by paying or by waiting.
 * - `flag`, `geo`, `mode`, `role` → **hide**: render nothing. No action by this
 *   user changes the answer, and a disabled button with no explanation is worse
 *   than no button — it advertises an unreleased feature, names a country
 *   restriction, or tells somebody what their colleagues can do.
 *
 * `mode` is on the hide side and it is the one worth pausing on: Date Mode is
 * something the user *can* turn on, but the control that turns it on lives in
 * settings and is not this gate. A capability that appeared with an "enable
 * Date Mode" prompt on every dating surface would be the same nag twenty times.
 */

import {
  DecisionSchema,
  type Decision,
  type DenyReason,
  CanResponseSchema,
  type CanResponse,
} from './entitlement.js';
import { FEATURE_KEYS, type FeatureKey } from './feature-keys.js';

/** What a surface does with a `Decision`. See the header. */
export type GateOutcome = 'allow' | 'upgrade' | 'hide';

/** The deny reasons a user can act on. Everything else hides. */
const ACTIONABLE_REASONS: ReadonlySet<DenyReason> = new Set<DenyReason>(['plan', 'quota']);

/** Turn a decision into the three things a screen can do with it. */
export function gateOutcome(decision: Decision): GateOutcome {
  if (decision.allowed) return 'allow';
  return ACTIONABLE_REASONS.has(decision.reason) ? 'upgrade' : 'hide';
}

/** The deny reasons `gateOutcome` turns into `hide`. */
export type HiddenReason = Exclude<DenyReason, 'plan' | 'quota'>;

/**
 * Why `gateOutcome` would hide this decision, or `undefined` when it would not.
 *
 * TASK-200 (PRD §12 q1254, owner 2026-10-26): Create Event's two children are
 * drawn for every viewer, so a child `can()` refused for `flag`, `geo`, `mode`
 * or `role` may not vanish. It is drawn disabled with a sentence, and this is
 * what picks the sentence. Every other control keeps the header's rule.
 */
export function hiddenBecause(decision: Decision): HiddenReason | undefined {
  if (decision.allowed || ACTIONABLE_REASONS.has(decision.reason)) return undefined;
  return decision.reason as HiddenReason;
}

/**
 * The transport the SDK needs.
 *
 * Structurally the global `fetch`, narrowed to what is used. Declaring it here
 * rather than referencing `typeof fetch` keeps the package buildable under a
 * `lib` that has no DOM types, which is what `apps/api` compiles with.
 */
export interface EntitlementFetch {
  (
    url: string,
    init?: {
      readonly method?: string;
      readonly headers?: Record<string, string>;
      readonly signal?: unknown;
    },
  ): Promise<{
    readonly ok: boolean;
    readonly status: number;
    json(): Promise<unknown>;
  }>;
}

export interface EntitlementClientOptions {
  /** Where the API lives, e.g. `https://api.jeiger.com/api/v1`. Trailing slash optional. */
  readonly baseUrl: string;
  readonly fetch: EntitlementFetch;
  /**
   * Headers added to every request — the caller's `Authorization` or cookie
   * forwarding. A function, so a server component can read the current
   * request's headers at call time rather than at construction.
   */
  readonly headers?: () => Record<string, string> | Promise<Record<string, string>>;
  /** How long a resolved decision is reused. Default 30 000 ms; `0` disables the memo. */
  readonly ttlMs?: number;
  /** Injected in tests so the TTL can be exercised without waiting. Default `Date.now`. */
  readonly now?: () => number;
  /**
   * The business this client answers for (ADR-176): sent as `businessId` on
   * every request, so a dashboard gets the route's answer. One client per
   * business, because the memo is keyed by feature key alone.
   */
  readonly businessId?: string;
  /**
   * The group or network an organizer console answers for (ADR-177), sent as
   * `groupId` / `networkId`. One subject per client: name at most one of the three.
   */
  readonly groupId?: string;
  readonly networkId?: string;
}

/**
 * What the SDK answers with when the endpoint cannot be reached.
 *
 * **A transport failure hides the control.** It does not show it, and it does
 * not offer an upgrade: the API will re-run the whole pipeline on the mutation
 * regardless, so an optimistic client can only produce a button that 403s.
 * Same posture as every other step of the pipeline — fail in the direction
 * where a capability does not leak.
 *
 * `flag` rather than a new reason, because `DENY_REASONS` is closed by PDD §6
 * and `flag` is what the client already renders as "this does not exist here".
 */
const UNREACHABLE: Decision = Object.freeze({ allowed: false, reason: 'flag' });

interface MemoEntry {
  readonly decision: Decision;
  readonly expiresAt: number;
}

export interface EntitlementClient {
  /** One key. Shares a request with anything else asked for in the same tick. */
  can(key: FeatureKey): Promise<Decision>;
  /** Several keys in one round trip. */
  canAll(keys: readonly FeatureKey[]): Promise<Partial<Record<FeatureKey, Decision>>>;
  /** `can`, reduced to what a screen does with it. */
  gate(key: FeatureKey): Promise<GateOutcome>;
  /** Drop the memo — call after a purchase or a plan change rather than waiting. */
  invalidate(): void;
}

/** The subject parameters, in a fixed order; the API refuses more than one. */
const SUBJECT_PARAMS = ['businessId', 'groupId', 'networkId'] as const;

function subjectQuery(options: EntitlementClientOptions): string {
  return SUBJECT_PARAMS.map((name) => {
    const id = options[name];
    return id === undefined ? '' : `&${name}=${encodeURIComponent(id)}`;
  }).join('');
}

/** `GET /me/can` allows at most this many keys per request (`CanQuerySchema`). */
const MAX_KEYS_PER_REQUEST = 50;

export function createEntitlementClient(options: EntitlementClientOptions): EntitlementClient {
  const { baseUrl, fetch: doFetch, headers, ttlMs = 30_000, now = Date.now } = options;
  const endpoint = `${baseUrl.replace(/\/+$/u, '')}/me/can`;
  const subject = subjectQuery(options);

  const memo = new Map<FeatureKey, MemoEntry>();
  /** Keys asked for in this tick, waiting for the batch to be sent. */
  let pending = new Set<FeatureKey>();
  /** The in-flight batch, shared by every caller that joined it. */
  let inFlight: Promise<Partial<Record<FeatureKey, Decision>>> | undefined;

  function memoised(key: FeatureKey): Decision | undefined {
    const entry = memo.get(key);
    if (entry === undefined) return undefined;
    if (entry.expiresAt <= now()) {
      memo.delete(key);
      return undefined;
    }
    return entry.decision;
  }

  function remember(key: FeatureKey, decision: Decision): void {
    if (ttlMs > 0) memo.set(key, { decision, expiresAt: now() + ttlMs });
  }

  /**
   * One request for one chunk of keys.
   *
   * A non-2xx response and a thrown transport error are the same thing here —
   * neither produced decisions — and both resolve every key to `UNREACHABLE`
   * rather than rejecting. A gate that throws would make every gated component
   * need a try/catch, and the failure mode of forgetting one is a blank screen.
   */
  async function requestChunk(keys: readonly FeatureKey[]): Promise<CanResponse['decisions']> {
    const query = keys.map((key) => `keys=${encodeURIComponent(key)}`).join('&');
    const init = { method: 'GET', headers: await resolveHeaders() };

    let payload: unknown;
    try {
      const response = await doFetch(`${endpoint}?${query}${subject}`, init);
      if (!response.ok) return {};
      payload = await response.json();
    } catch {
      return {};
    }

    // The response is re-validated rather than trusted: it crosses a process
    // boundary, and a decision the client cannot parse must not be narrowed to
    // `allowed` by an optimistic cast.
    const parsed = CanResponseSchema.safeParse(payload);
    return parsed.success ? parsed.data.decisions : {};
  }

  async function resolveHeaders(): Promise<Record<string, string>> {
    const base = { Accept: 'application/json' };
    if (headers === undefined) return base;
    return { ...base, ...(await headers()) };
  }

  /**
   * Send whatever accumulated in `pending`.
   *
   * Scheduled with a resolved promise rather than a timer: everything that asks
   * within the same microtask tick — which is what a React render pass is —
   * joins one request, and nothing is delayed by a millisecond that a test then
   * has to wait for.
   */
  function schedule(): Promise<Partial<Record<FeatureKey, Decision>>> {
    inFlight ??= Promise.resolve().then(async () => {
      const keys = [...pending];
      pending = new Set();
      inFlight = undefined;

      const decisions: Partial<Record<FeatureKey, Decision>> = {};
      for (let index = 0; index < keys.length; index += MAX_KEYS_PER_REQUEST) {
        const chunk = keys.slice(index, index + MAX_KEYS_PER_REQUEST);
        // Sequential: the chunks share a memo and a connection, and a client
        // that fired ten parallel requests on first paint would be doing the
        // thing batching exists to prevent.
        // oxlint-disable-next-line no-await-in-loop
        Object.assign(decisions, await requestChunk(chunk));
      }

      for (const key of keys) {
        const decision = decisions[key] ?? UNREACHABLE;
        decisions[key] = decision;
        // Only a real answer is remembered. Memoising `UNREACHABLE` would keep
        // a control hidden for the whole TTL after one dropped request.
        if (decision !== UNREACHABLE) remember(key, decision);
      }
      return decisions;
    });
    return inFlight;
  }

  return {
    async can(key) {
      const cached = memoised(key);
      if (cached !== undefined) return cached;

      pending.add(key);
      const decisions = await schedule();
      return decisions[key] ?? UNREACHABLE;
    },

    async canAll(keys) {
      const answered: Partial<Record<FeatureKey, Decision>> = {};
      const wanted: FeatureKey[] = [];

      for (const key of keys) {
        const cached = memoised(key);
        if (cached === undefined) wanted.push(key);
        else answered[key] = cached;
      }
      if (wanted.length === 0) return answered;

      for (const key of wanted) pending.add(key);
      const decisions = await schedule();
      for (const key of wanted) answered[key] = decisions[key] ?? UNREACHABLE;
      return answered;
    },

    async gate(key) {
      return gateOutcome(await this.can(key));
    },

    invalidate() {
      memo.clear();
    },
  };
}

/**
 * Narrow an untrusted value to a `Decision`.
 *
 * For a surface that receives a decision through some channel other than this
 * client — a server component passing one to a client component as a prop, a
 * WebSocket push. Returns `undefined` rather than throwing, and `undefined`
 * should be treated as `UNREACHABLE` by the caller.
 */
export function parseDecision(value: unknown): Decision | undefined {
  const parsed = DecisionSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** Every catalogued key, for a surface that wants the whole matrix at once. */
export function allFeatureKeys(): readonly FeatureKey[] {
  return FEATURE_KEYS;
}
