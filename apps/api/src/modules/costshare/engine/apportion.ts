/**
 * PDD §8.3's apportionment engine (`CS-1`, `CS-2`). Pure: no clock, no store,
 * no configuration read — `costshare.pct_steps` arrives as an argument, so the
 * property tests can hand it any step list an administrator could save.
 *
 * ```ts
 * case 'ORGANIZER_ALL': share_pct = isOrganizer ? 100 : 0
 * case 'EQUAL':         share_pct = round(100 / n, stepFor(n))
 * case 'CUSTOM':        assert(sum === 100 && all(pct ∈ steps))
 * case 'FIFTY_FIFTY':   assert(n === 2); share_pct = 50
 * case 'RPS_CHALLENGE': share_pct = null   // bound after the game
 * ```
 *
 * ## Three things PDD §8.3 leaves open, and what this does (ADR-053 §4)
 *
 * - **`stepFor(n)` is undefined.** Shares are whole percentages
 *   (`event_participants.share_pct smallint`) that must total 100, so `EQUAL`
 *   is the largest-remainder split: everybody gets `⌊100 / n⌋` and the
 *   leftover points go one each to the first rows — the organizer first. Three
 *   people pay 34 / 33 / 33. `EQUAL` is not held to the custom steps, which
 *   could not split a group of three at all (PRD §12 q234).
 * - **The organizer is a row.** §8.3's `isOrganizer` puts the organizer in the
 *   list, so an equal split of an organizer and two guests is thirds, and
 *   CS-2's "2 persons" is the organizer and one invitee.
 * - **Inputs a scheme does not take are refused, not ignored** — a percentage
 *   under anything but `CUSTOM`, and a cost override under `RPS_CHALLENGE`
 *   (CS-2: it "hides other cost inputs"). A client that sent one has a form
 *   that disagrees with the server, and silently dropping it would hide that.
 *
 * Every refusal is a structured field error, all of them at once, so the form
 * can mark every wrong row in one round trip.
 *
 * ## Saving is not sending (TASK-143, PRD §12 q1237)
 *
 * `requireParties: false` — saving the terms and drawing the Draft table — lets
 * `ORGANIZER_ALL` and `EQUAL` through with the organizer alone, who then holds
 * 100%: a Meetup's cost share is chosen before anybody is invited. Send leaves
 * it at the default `true`, so nothing is ever sent to fewer than two people.
 * `CUSTOM` is per person and the two-person schemes are for exactly two, so
 * neither is relaxed.
 */

import {
  DATE_EVENT_PARTY_SIZE,
  equalSplit,
  notInStepsMessage,
  ORGANIZER_PARTY,
  schemeHidesCostInputs,
  schemeTakesPercentages,
  TWO_PARTY_SCHEMES,
  type CostShareEventType,
  type CostShareFieldError,
  type CostShareInput,
  type CostShareParty,
  type CostShareScheme,
} from '@jeiger/contracts';

export interface ApportionInput {
  readonly eventType: CostShareEventType;
  readonly scheme: CostShareScheme;
  /** Every row: the organizer first, then the participants who are still on the event. */
  readonly parties: readonly CostShareParty[];
  /** `undefined` when the form sent none. */
  readonly shares: readonly CostShareInput[] | undefined;
  readonly overrideProvided: boolean;
  /** `costshare.pct_steps`. */
  readonly steps: readonly number[];
  /**
   * Whether fewer than two parties is refused. `true` (the default) at Send;
   * `false` when the terms are saved, for the schemes that can wait (above).
   */
  readonly requireParties?: boolean;
}

/** The schemes whose terms may be saved before anybody is invited (TASK-143). */
const SAVABLE_ALONE: ReadonlySet<CostShareScheme> = new Set(['ORGANIZER_ALL', 'EQUAL']);

export interface ApportionedShare {
  readonly party: CostShareParty;
  /** `null` under `RPS_CHALLENGE`. */
  readonly pct: number | null;
}

export type ApportionResult =
  | { readonly ok: true; readonly shares: readonly ApportionedShare[] }
  | { readonly ok: false; readonly errors: readonly CostShareFieldError[] };

export function apportion(input: ApportionInput): ApportionResult {
  const errors: CostShareFieldError[] = [];
  const { scheme, parties } = input;
  const n = parties.length;

  const twoParty =
    input.eventType === 'date' ||
    (TWO_PARTY_SCHEMES as readonly CostShareScheme[]).includes(scheme);
  if (twoParty && n !== DATE_EVENT_PARTY_SIZE) {
    errors.push({
      field: 'participants',
      code: 'party_count',
      message: 'This scheme is for exactly two people: you and one participant.',
    });
  } else if (n < 2 && (input.requireParties !== false || !SAVABLE_ALONE.has(scheme))) {
    errors.push({
      field: 'participants',
      code: 'party_count',
      message: 'Add at least one participant to share the cost with.',
    });
  }

  if (!schemeTakesPercentages(scheme) && input.shares !== undefined) {
    errors.push({
      field: 'shares',
      code: 'unexpected_input',
      message: 'This scheme computes the shares; percentages cannot be entered.',
    });
  }
  if (schemeHidesCostInputs(scheme) && input.overrideProvided) {
    errors.push({
      field: 'estimatedCostOverrideMinor',
      code: 'unexpected_input',
      message: 'The Rock-Paper-Scissors Challenge takes no cost inputs: the loser pays the bill.',
    });
  }

  let shares: ApportionedShare[];
  switch (scheme) {
    case 'ORGANIZER_ALL': {
      shares = parties.map((party) => ({ party, pct: party === ORGANIZER_PARTY ? 100 : 0 }));
      break;
    }
    case 'EQUAL': {
      const split = equalSplit(n);
      shares = parties.map((party, index) => ({ party, pct: split[index] ?? 0 }));
      break;
    }
    case 'FIFTY_FIFTY': {
      shares = parties.map((party) => ({ party, pct: 50 }));
      break;
    }
    case 'RPS_CHALLENGE': {
      shares = parties.map((party) => ({ party, pct: null }));
      break;
    }
    case 'CUSTOM': {
      shares = custom(input, errors);
      break;
    }
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, shares };
}

function custom(input: ApportionInput, errors: CostShareFieldError[]): ApportionedShare[] {
  const known = new Set<string>(input.parties);
  const allowed = new Set(input.steps);
  const given = new Map<string, number>();

  for (const [index, share] of (input.shares ?? []).entries()) {
    if (!known.has(share.party)) {
      errors.push({
        field: `shares[${index}].party`,
        code: 'unknown_party',
        message: 'That person is not on this event.',
        party: share.party,
      });
      continue;
    }
    if (given.has(share.party)) {
      errors.push({
        field: `shares[${index}].party`,
        code: 'duplicate_share',
        message: 'This person already has a share.',
        party: share.party,
      });
      continue;
    }
    given.set(share.party, share.pct);
    if (!allowed.has(share.pct)) {
      errors.push({
        field: `shares[${index}].pct`,
        code: 'not_in_steps',
        message: notInStepsMessage(input.steps),
        party: share.party,
      });
    }
  }

  for (const party of input.parties) {
    if (!given.has(party)) {
      errors.push({
        field: 'shares',
        code: 'missing_share',
        message: 'Everyone on the event needs a share.',
        party,
      });
    }
  }

  const total = [...given.values()].reduce((sum, pct) => sum + pct, 0);
  if (total !== 100) {
    errors.push({
      field: 'shares',
      code: 'sum_not_100',
      message: `The shares add up to ${total}%; they must add up to 100%.`,
    });
  }

  return input.parties.map((party) => ({ party, pct: given.get(party) ?? 0 }));
}

/**
 * Split an amount in minor units by whole percentages, exactly. Lives in
 * `@jeiger/contracts` since P52 so the web form's preview uses the same cents.
 */
export { allocateMinor } from '@jeiger/contracts';

/** `EQUAL`'s whole percentages; in `@jeiger/contracts` since TASK-143 for the per-person estimate. */
export { equalSplit } from '@jeiger/contracts';
