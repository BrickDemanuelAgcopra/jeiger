import 'server-only';

/**
 * Events ▸ Tournaments and ▸ Tournament Rulesets — the reads (TASK-244f ·
 * `TRN-1`, `TRN-2`; PDD §8.14). Each parsed with its contracts wire schema, so
 * a shape the API changes reads as "unavailable" rather than a wrong figure
 * (the P51 rule).
 *
 * Tournaments and rulesets read with `permission.community.read`; a
 * tournament's offline-fee bill with `permission.analytics.view` (TASK-244h's
 * finance read). All three are non-mutating, so the Read-only Auditor sees the
 * whole console. The writes are `tournaments.actions.ts`.
 */

import {
  TournamentFeeBillViewSchema,
  TournamentRulesetViewSchema,
  TournamentViewSchema,
  type RulesetStatus,
  type TournamentFeeBillView,
  type TournamentRulesetView,
  type TournamentSport,
  type TournamentStatus,
  type TournamentView,
} from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';
import { TOURNAMENT_PAGE_SIZE } from '@/lib/tournament-consoles';

/**
 * `GET /admin/tournaments` answers `{ items, total }` (the controller's own
 * return type); no contracts schema names that page yet, so it is stated here
 * over the strict `TournamentViewSchema` every item must satisfy.
 */
const AdminTournamentPageSchema = z
  .object({ items: z.array(TournamentViewSchema), total: z.int().min(0) })
  .strict();
export type AdminTournamentPage = z.infer<typeof AdminTournamentPageSchema>;

async function parsed<T>(path: string, schema: z.ZodType<T>): Promise<ReadResult<T>> {
  const result = await readApi<unknown>(path);
  if (!result.ok) return result;
  const shape = schema.safeParse(result.data);
  return shape.success ? { ok: true, data: shape.data } : { ok: false, reason: 'unavailable' };
}

export function listTournaments(filter: {
  readonly status?: TournamentStatus;
  readonly offset: number;
}): Promise<ReadResult<AdminTournamentPage>> {
  return parsed(
    `/admin/tournaments${queryString({
      status: filter.status,
      limit: TOURNAMENT_PAGE_SIZE,
      offset: filter.offset === 0 ? undefined : filter.offset,
    })}`,
    AdminTournamentPageSchema,
  );
}

export function getTournament(id: string): Promise<ReadResult<TournamentView>> {
  return parsed(`/admin/tournaments/${encodeURIComponent(id)}`, TournamentViewSchema);
}

/** A tournament's offline-fee bill; `not_found` until the sweep has written one. */
export function getTournamentFeeBill(id: string): Promise<ReadResult<TournamentFeeBillView>> {
  return parsed(
    `/admin/tournaments/${encodeURIComponent(id)}/fee-bill`,
    TournamentFeeBillViewSchema,
  );
}

export function listRulesets(filter: {
  readonly sport?: TournamentSport;
  readonly status?: RulesetStatus;
}): Promise<ReadResult<TournamentRulesetView[]>> {
  return parsed(
    `/admin/tournament-rulesets${queryString({ sport: filter.sport, status: filter.status })}`,
    z.array(TournamentRulesetViewSchema),
  );
}

export function getRuleset(id: string): Promise<ReadResult<TournamentRulesetView>> {
  return parsed(
    `/admin/tournament-rulesets/${encodeURIComponent(id)}`,
    TournamentRulesetViewSchema,
  );
}
