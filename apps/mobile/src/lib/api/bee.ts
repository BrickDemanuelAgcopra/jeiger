/**
 * Dates powered by Bee, as the phone reads and writes it (TASK-105e ·
 * `DATE-7`; ADR-161). The web twin is `beeHome`/`beeProposals` in
 * `apps/web/src/lib/server/dating.ts` and `saveBeeAnswers`/`respondToBee` in
 * its dating actions.
 *
 * - `GET /me/dating/bee` is `offered: false` to everybody outside the pilot and
 *   records the person's `bee_pilot` exposure itself (ADR-161 §2), so the
 *   phone posts no beacon for Bee.
 * - `GET /me/dating/bee/proposals` — the first read of a UTC day **draws**
 *   that day's set (q1086), so a screen asks it only once the questionnaire is
 *   complete.
 * - Reads are `Read<T>` (parsed, `null` for a missing section, `Refused`
 *   keeping `can()`'s step); writes are parsed with the contracts schemas
 *   before any request and throw `ApiError`, which `refusalOf` words.
 */

import {
  BeeAnswersInputSchema,
  BeeHomeSchema,
  BeeProposalPageSchema,
  BeeRespondInputSchema,
  BeeRespondResultSchema,
  type BeeAnswer,
  type BeeHome,
  type BeeProposalPage,
  type BeeRespondResult,
  type BeeResponse,
} from '@jeiger/contracts';

import { api } from './client';
import { readGated } from './dating';
import type { Read } from './refusal';

export async function beeHome(): Promise<Read<BeeHome>> {
  return readGated('/me/dating/bee', BeeHomeSchema);
}

export async function beeProposals(): Promise<Read<BeeProposalPage>> {
  return readGated('/me/dating/bee/proposals', BeeProposalPageSchema);
}

/** `PUT /me/dating/bee/answers` — answers the API merges into the saved ones; the home as it now reads. */
export async function saveBeeAnswers(answers: readonly BeeAnswer[]): Promise<BeeHome> {
  const body = BeeAnswersInputSchema.parse({ answers });
  return api({ method: 'PUT', path: '/me/dating/bee/answers', body }, BeeHomeSchema);
}

/** `POST /me/dating/bee/proposals/:id` — accept or decline one proposal. */
export async function respondToBee(
  proposalId: string,
  response: BeeResponse,
): Promise<BeeRespondResult> {
  const body = BeeRespondInputSchema.parse({ response });
  return api(
    {
      method: 'POST',
      path: `/me/dating/bee/proposals/${encodeURIComponent(proposalId)}`,
      body,
    },
    BeeRespondResultSchema,
  );
}
