/**
 * Who is acting on a tournament route, built once from the request: the account,
 * what `can()` is told about it (`buildEntitlementContext`) and what the flags
 * are told (`buildFlagContext`) — both from server-established facts only.
 */

import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../entitlement/can/entitlement-context.js';
import { buildFlagContext, type FlagRequestContext } from '../flags/flag-context.js';
import type { Principal } from '../identity/identity.types.js';
import type { TournamentActor } from './tournament-gate.service.js';

export type TournamentRequest = EntitlementRequest & FlagRequestContext;

export function actorOf(principal: Principal, request: TournamentRequest): TournamentActor {
  return {
    userId: principal.id,
    entitlement: buildEntitlementContext(request),
    flags: buildFlagContext(request),
  };
}
