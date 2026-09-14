/**
 * What an approved percentage counter-proposal does to everybody else's share
 * (`CS-6`; PDD §8.2 "organizer approve ▶ Accepted (event terms updated)";
 * ADR-055 §1, PRD §12 q249). Pure, like `apportion`.
 *
 * PDD §8.2 says the terms are updated and the P47 prompt says the apportionment
 * is re-validated and anyone whose share moved is re-invited; neither says how
 * the rest of the bill moves. So:
 *
 * - the proposer's share becomes the proposed percentage;
 * - the other `100 − pct` points are split over the **other** parties — the
 *   organizer and every participant still on the event — **in proportion to
 *   what they held**, as whole percentages by largest remainder (ties to the
 *   earlier row, the organizer first). Somebody who paid nothing still pays
 *   nothing, so under *Organizer covers all* only the organizer moves. If every
 *   other party held 0, they split the rest equally;
 * - the result is not held to `costshare.pct_steps`, for the reason `EQUAL` is
 *   not (q234): a proportional split of 70 points over 34 and 33 cannot land on
 *   tens.
 *
 * Refused, as structured field errors: a party whose share is unbound (the RPS
 * Challenge — already refused when the counter was made), a proposer who is no
 * longer on the event, and a proposer with nobody to hand the rest to.
 */

import { ORGANIZER_PARTY, type CostShareFieldError, type CostShareParty } from '@jeiger/contracts';

export interface CurrentShare {
  readonly party: CostShareParty;
  readonly pct: number | null;
}

export type ReapportionResult =
  | {
      readonly ok: true;
      readonly shares: readonly { readonly party: CostShareParty; readonly pct: number }[];
      /** Parties other than the proposer whose percentage moved. */
      readonly changed: readonly CostShareParty[];
    }
  | { readonly ok: false; readonly errors: readonly CostShareFieldError[] };

export function reapportionForCounter(
  current: readonly CurrentShare[],
  proposer: CostShareParty,
  pct: number,
): ReapportionResult {
  if (!Number.isInteger(pct) || pct < 0 || pct > 100) {
    return refuse('pct', `${pct} is not a whole percentage.`, proposer);
  }
  if (current.some((row) => row.pct === null)) {
    return {
      ok: false,
      errors: [
        {
          field: 'pct',
          code: 'unexpected_input',
          message: 'These shares are decided by a game, not a percentage.',
        },
      ],
    };
  }
  if (!current.some((row) => row.party === proposer)) {
    return refuse('participantId', 'This participant is no longer on the event.', proposer);
  }
  const others = current.filter((row) => row.party !== proposer);
  const rest = 100 - pct;
  if (others.length === 0) {
    return rest === 0
      ? { ok: true, shares: [{ party: proposer, pct }], changed: [] }
      : refuse('pct', 'Nobody else is left to pay the rest.', proposer);
  }

  const held = others.map((row) => row.pct ?? 0);
  const total = held.reduce((sum, value) => sum + value, 0);
  const weights = total === 0 ? others.map(() => 1) : held;
  const weightSum = weights.reduce((sum, value) => sum + value, 0);

  const parts = weights.map((weight) => Math.floor((rest * weight) / weightSum));
  let leftover = rest - parts.reduce((sum, value) => sum + value, 0);
  const order = weights
    .map((weight, index) => ({ index, remainder: (rest * weight) % weightSum }))
    .toSorted((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order) {
    if (leftover === 0) break;
    parts[index] = (parts[index] ?? 0) + 1;
    leftover -= 1;
  }

  const newPct = new Map<CostShareParty, number>(
    others.map((row, index) => [row.party, parts[index] ?? 0]),
  );
  newPct.set(proposer, pct);
  const shares = current.map((row) => ({ party: row.party, pct: newPct.get(row.party) ?? 0 }));
  const changed = others
    .filter((row) => (newPct.get(row.party) ?? 0) !== row.pct)
    .map((row) => row.party);
  return { ok: true, shares, changed };
}

function refuse(field: string, message: string, party: CostShareParty): ReapportionResult {
  return {
    ok: false,
    errors: [
      {
        field,
        code: 'share_unbalanced',
        message,
        ...(party === ORGANIZER_PARTY ? {} : { party }),
      },
    ],
  };
}
