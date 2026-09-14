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
 */

import {
  DATE_EVENT_PARTY_SIZE,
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
}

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
  } else if (n < 2) {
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

/** `n` whole percentages, as equal as integers allow, summing to 100; the leftover to the first rows. */
export function equalSplit(n: number): number[] {
  if (n <= 0) return [];
  const base = Math.floor(100 / n);
  const leftover = 100 - base * n;
  return Array.from({ length: n }, (_, index) => base + (index < leftover ? 1 : 0));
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
        message: `A share must be one of ${[...allowed].toSorted((a, b) => a - b).join(', ')}%.`,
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
 * Split an amount in minor units by whole percentages, exactly: the parts sum to
 * `total` to the cent. Each part is `⌊total × pct / 100⌋`, and the cents that
 * floor leaves over go to the largest fractional remainders, ties to the earlier
 * row. No floating point touches money (CLAUDE.md).
 */
export function allocateMinor(total: number, pcts: readonly number[]): number[] {
  if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(total * 100)) {
    throw new RangeError(`allocateMinor: ${total} is not a safe non-negative amount`);
  }
  const sum = pcts.reduce((acc, pct) => acc + pct, 0);
  if (sum !== 100) throw new RangeError(`allocateMinor: percentages sum to ${sum}, not 100`);

  const parts = pcts.map((pct) => Math.floor((total * pct) / 100));
  let leftover = total - parts.reduce((acc, part) => acc + part, 0);
  const order = pcts
    .map((pct, index) => ({ index, remainder: (total * pct) % 100 }))
    .toSorted((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order) {
    if (leftover === 0) break;
    parts[index] = (parts[index] ?? 0) + 1;
    leftover -= 1;
  }
  return parts;
}
