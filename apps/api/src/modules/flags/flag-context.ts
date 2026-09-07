/**
 * Building a `FlagContext` from a request.
 *
 * The rule this file exists to enforce: **targeting input comes from the server,
 * not from the caller.** Country, city, plan, groups, networks and user type all
 * decide whether a gated feature is available, so accepting them as query
 * parameters would let anyone unlock a regionally-gated or plan-gated capability
 * by asking for it. They are read from the authenticated request instead.
 *
 * `platform` and `device` are the exceptions, and deliberately so: the server
 * genuinely cannot know them, and neither grants a capability on its own —
 * `/flags/evaluate` decides what a client *offers*, while every mutation re-runs
 * the PDD §6 pipeline server-side before it does anything.
 *
 * Most fields are unpopulated today because their sources arrive later: P10
 * authenticates (`userId`, `userType`), P14 resolves the plan, P15 resolves geo.
 * Each is read from the request shape those prompts will fill rather than left
 * out, so a flag targeted by country starts working when geo lands instead of
 * needing this file to be found again.
 */

import type { FlagContext, FlagPlatform, FlagUserType } from '@jeiger/contracts';

/**
 * The slice of the request this reads.
 *
 * Structural, and every field optional: it describes what P10/P14/P15 will
 * attach, so nothing here breaks while they are still to come. `AdminGuard`
 * reads `request.user` the same way.
 */
export interface FlagRequestContext {
  user?: {
    id?: string;
    /** Which audience this account belongs to (feature map §29). */
    userType?: FlagUserType;
    planId?: string;
    groupIds?: readonly string[];
    networkIds?: readonly string[];
    businessCategory?: string;
  };
  /** Attached by the P15 geo resolver: ISO-3166-1 alpha-2 and a city name. */
  geo?: { country?: string; city?: string };
}

/** What a client may state about itself. */
export interface FlagClientHints {
  platform?: FlagPlatform | undefined;
  device?: string | undefined;
}

/**
 * Merge the two into one context.
 *
 * Absent fields stay absent rather than becoming empty strings: `FlagContext`'s
 * contract is that a targeting dimension the context cannot answer does *not*
 * match, and `''` would be an answer — one that happens to match nothing today
 * and would match a rule containing `''` tomorrow.
 */
export function buildFlagContext(
  request: FlagRequestContext,
  hints: FlagClientHints = {},
): FlagContext {
  const context: {
    -readonly [Key in keyof FlagContext]: FlagContext[Key];
  } = {};

  const { user, geo } = request;
  if (user?.id !== undefined) context.userId = user.id;
  if (user?.userType !== undefined) context.userType = user.userType;
  if (user?.planId !== undefined) context.planId = user.planId;
  if (user?.groupIds !== undefined) context.groupIds = user.groupIds;
  if (user?.networkIds !== undefined) context.networkIds = user.networkIds;
  if (user?.businessCategory !== undefined) context.businessCategory = user.businessCategory;
  if (geo?.country !== undefined) context.country = geo.country;
  if (geo?.city !== undefined) context.city = geo.city;
  if (hints.platform !== undefined) context.platform = hints.platform;
  if (hints.device !== undefined) context.device = hints.device;

  return context;
}
