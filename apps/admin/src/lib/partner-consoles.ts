/**
 * Monetization ▸ Partnerships/Affiliates and ▸ Commissions & Rev-Share — the
 * consoles' pure vocabulary (TASK-106l · `MON-4`, `MON-3`; feature map §39
 * "Partnerships & affiliates", "Transaction commissions & partner
 * revenue-share", §40; ADR-164).
 *
 * Every control is derived from the contracts' own tables, so a button exists
 * only where the service would accept it:
 *
 * - a partner's activate/suspend/reinstate/terminate from `partnerTransition`,
 *   the reason box from `partnerActionNeedsReason` (the service's own list);
 * - a contract's activate/end from `partnerContractTransition`;
 * - "Make a link" only for a linking kind (`LINKING_PARTNER_KINDS`) that is
 *   `active` with a contract in force (`partnerContractInForce`) — the
 *   service's `not_linking` and `not_active`; Disable only on a live link.
 *
 * `test/unit/partner-consoles.test.ts` sweeps each against its catalogue in
 * both directions.
 *
 * Pure: no `server-only`, so the test and the Client Components import it.
 */

import {
  AFFILIATE_CONVERSION_STATES,
  IdSchema,
  LINKING_PARTNER_KINDS,
  PARTNER_ACTIONS,
  PARTNER_CONTRACT_ACTIONS,
  PARTNER_KINDS,
  PARTNER_STATES,
  partnerActionNeedsReason,
  partnerContractInForce,
  partnerContractTransition,
  partnerTransition,
  type AffiliateConversionState,
  type AffiliateRefusalReason,
  type FeeScheduleRow,
  type FeeStream,
  type Partner,
  type PartnerAction,
  type PartnerContractAction,
  type PartnerContractState,
  type PartnerKind,
  type PartnerState,
} from '@jeiger/contracts';
import { formatMoney } from '@jeiger/ui';

import { SYNDICATION_PATH } from '@/lib/ad-inventory-consoles';

/** Advertising ▸ Placements ▸ Syndication (TASK-106n), where a network's share is reported. */
export { SYNDICATION_PATH };

/* -------------------------------------------------------------------- paths */

export const AFFILIATES_PATH = '/monetization/partnerships-affiliates';
export const CONVERSIONS_PATH = `${AFFILIATES_PATH}/conversions`;
export const COMMISSIONS_PATH = '/monetization/commissions-rev-share';

export function partnerPath(id: string): string {
  return `${AFFILIATES_PATH}/partners/${encodeURIComponent(id)}`;
}

export function conversionPath(id: string): string {
  return `${CONVERSIONS_PATH}/${encodeURIComponent(id)}`;
}

/* ----------------------------------------------------------------- partners */

export const PARTNER_KIND_LABELS: Readonly<Record<PartnerKind, string>> = {
  affiliate: 'Affiliate — earns on purchases its links bring',
  brand: 'Brand — a brand partnership; may carry links',
  integration: 'Integration — an ordering or service provider; carries no links',
};

export const PARTNER_ACTION_LABELS: Readonly<
  Record<PartnerAction, { readonly label: string; readonly effect: string }>
> = {
  activate: {
    label: 'Activate',
    effect: 'Its links take clicks and earn once a contract is in force.',
  },
  suspend: {
    label: 'Suspend',
    effect: 'Clicks and new attributions stop at once; conversions already made stand.',
  },
  reinstate: {
    label: 'Reinstate',
    effect: 'Clicks and attribution resume under the contract in force.',
  },
  terminate: {
    label: 'Terminate',
    effect: 'For good: the active contract ends and the partner never returns.',
  },
};

export const PARTNER_STATE_TONES: Readonly<
  Record<PartnerState, 'success' | 'warning' | 'danger' | 'neutral'>
> = {
  pending: 'warning',
  active: 'success',
  suspended: 'danger',
  terminated: 'neutral',
};

/** The actions allowed from a state, in the catalogue's order. */
export function partnerActionsFor(state: PartnerState): readonly PartnerAction[] {
  return PARTNER_ACTIONS.filter((action) => partnerTransition(state, action) !== null);
}

/** Whether a reason box belongs in the form for these actions. */
export function reasonNeededFor(actions: readonly PartnerAction[]): readonly PartnerAction[] {
  return actions.filter((action) => partnerActionNeedsReason(action));
}

/* ---------------------------------------------------------------- contracts */

export const CONTRACT_ACTION_LABELS: Readonly<
  Record<PartnerContractAction, { readonly label: string; readonly effect: string }>
> = {
  activate: {
    label: 'Activate',
    effect: 'Governs the next click. The contract in force now, if any, ends in the same step.',
  },
  end: {
    label: 'End',
    effect: 'No new clicks under it. Windows already given on a click stand.',
  },
};

export function contractActionsFor(state: PartnerContractState): readonly PartnerContractAction[] {
  return PARTNER_CONTRACT_ACTIONS.filter(
    (action) => partnerContractTransition(state, action) !== null,
  );
}

/** A terminated partner takes no contract (the service's `not_active`). */
export function contractsWritable(state: PartnerState): boolean {
  return state !== 'terminated';
}

/* -------------------------------------------------------------------- links */

/**
 * Whether "Make a link" is drawn, and if not, why — the service's
 * `not_linking` (an integration) and `not_active` (not active, or no contract
 * in force at `now`). The `affiliates` flag for the partner's country is
 * judged by the service alone.
 */
export function linkMaking(
  partner: Pick<Partner, 'kind' | 'state' | 'contract'>,
  now: Date,
): { readonly allowed: true } | { readonly allowed: false; readonly why: string } {
  if (!LINKING_PARTNER_KINDS.includes(partner.kind)) {
    return { allowed: false, why: 'An integration partner carries no links.' };
  }
  if (partner.state !== 'active') {
    return { allowed: false, why: `A ${partner.state} partner’s links take no clicks.` };
  }
  const contract = partner.contract;
  if (
    contract === null ||
    !partnerContractInForce(
      {
        state: contract.state,
        startsAt: new Date(contract.startsAt),
        endsAt: contract.endsAt === null ? null : new Date(contract.endsAt),
      },
      now,
    )
  ) {
    return { allowed: false, why: 'No contract is in force, so a link could not be followed.' };
  }
  return { allowed: true };
}

/* -------------------------------------------------------------- conversions */

export const CONVERSION_STATE_LABELS: Readonly<
  Record<
    AffiliateConversionState,
    { readonly label: string; readonly tone: 'success' | 'warning' | 'danger' | 'neutral' }
  >
> = {
  attributed: { label: 'Attributed', tone: 'success' },
  refused: { label: 'Refused', tone: 'warning' },
  reversed: { label: 'Reversed', tone: 'neutral' },
};

export const REFUSAL_REASON_TEXT: Readonly<Record<AffiliateRefusalReason, string>> = {
  partner_inactive: 'The partner was not active when the purchase was made.',
  self_referral:
    'The buyer is the partner — its own account, a member of its business, or a sale by its business.',
  too_fast: 'The purchase followed the click faster than affiliates.min_seconds_to_convert allows.',
};

/* --------------------------------------------------------- commission streams */

/**
 * The commission streams keyed on a partner (feature map §39 "Transaction
 * commissions & partner revenue-share"), what each is keyed on, who pays,
 * and where it is reconciled. A row's partner id links to the console of the
 * thing it names.
 */
export interface CommissionStream {
  readonly stream: FeeStream;
  readonly what: string;
  /** What `fee_schedule.partner_id` names on this stream's rows, or `null` when nothing does. */
  readonly partnerIs: 'partner' | 'program' | 'network' | null;
  readonly payer: 'jeiger' | 'business';
  readonly reconciled: string;
}

export const COMMISSION_STREAMS: readonly CommissionStream[] = [
  {
    stream: 'referral_commission',
    what: 'A share of a referred job’s reported value, fixed on the job and capped at it.',
    partnerIs: 'program',
    payer: 'business',
    reconciled:
      'On the member’s monthly partner statement, net of claw-backs (Certified Partner Program ▸ Statements).',
  },
  {
    stream: 'affiliate_commission',
    what: 'What JEIGER pays an affiliate on a purchase its link brought, fixed on the conversion and capped at the price.',
    partnerIs: 'partner',
    payer: 'jeiger',
    reconciled:
      'Accrual and reversal entries on each conversion (Partnerships/Affiliates ▸ Conversions). Payouts are TASK-106i and not built: nothing is paid yet.',
  },
  {
    stream: 'commission_ordering',
    what: 'JEIGER’s share of an order a delivery, takeout or catering provider reports as referred.',
    partnerIs: null,
    payer: 'business',
    reconciled:
      'Each reported order is one pending transaction. Reconciling a provider’s statement against them is TASK-106i and not built (PRD §12 q882).',
  },
  {
    stream: 'ad_syndication_share',
    what: 'What a syndication network keeps of the gross it reports for a campaign, fixed per campaign-day.',
    partnerIs: 'network',
    payer: 'jeiger',
    reconciled:
      'The syndication report (Advertising ▸ Placements ▸ Syndication). The share is recorded as owed on the advertiser’s invoice and settled with the network off-platform.',
  },
];

/** Where a row's partner id leads: the console of the thing it names. */
export function partnerIdHref(
  partnerIs: CommissionStream['partnerIs'],
  partnerId: string,
): string | null {
  if (partnerIs === 'partner') return partnerPath(partnerId);
  if (partnerIs === 'program') {
    return `/monetization/certified-partner-program/programs/${encodeURIComponent(partnerId)}`;
  }
  if (partnerIs === 'network') return SYNDICATION_PATH;
  return null;
}

/** A fee row's rate as a sentence: basis points as a percentage, a fixed fee in its currency. */
export function feeRowText(
  row: Pick<FeeScheduleRow, 'feeType' | 'value' | 'currency' | 'tiers'>,
): string {
  if (row.feeType === 'pct') return `${((row.value ?? 0) / 100).toFixed(2)}%`;
  if (row.feeType === 'fixed') return formatMoney(row.value ?? 0, row.currency);
  return `tiered, ${row.tiers?.length ?? 0} rungs`;
}

/* ----------------------------------------------------------------- outcomes */

/** The outcomes a redirect lands with (`?done=`) — a closed list, the P52 rule. */
export const PARTNER_OUTCOMES = {
  registered:
    'Registered as pending. Nothing is earned until it is active with a contract in force.',
  activated: 'Active. Its links take clicks once a contract is in force.',
  suspended: 'Suspended. Clicks and new attributions stopped.',
  reinstated: 'Reinstated.',
  terminated: 'Terminated. The active contract ended.',
  drafted: 'The contract was drafted. It governs nothing until it is activated.',
  contract_activated: 'The contract is in force; any earlier one ended.',
  contract_ended: 'The contract ended. Windows already given stand.',
  linked: 'The link was made. Share its address below.',
  disabled: 'The link was disabled. Windows already given stand.',
} as const;
export type PartnerOutcome = keyof typeof PARTNER_OUTCOMES;

export const OUTCOME_OF_PARTNER_ACTION: Readonly<Record<PartnerAction, PartnerOutcome>> = {
  activate: 'activated',
  suspend: 'suspended',
  reinstate: 'reinstated',
  terminate: 'terminated',
};

export const OUTCOME_OF_CONTRACT_ACTION: Readonly<Record<PartnerContractAction, PartnerOutcome>> = {
  activate: 'contract_activated',
  end: 'contract_ended',
};

export function partnerOutcomeOf(value: unknown): PartnerOutcome | undefined {
  return typeof value === 'string' && Object.hasOwn(PARTNER_OUTCOMES, value)
    ? (value as PartnerOutcome)
    : undefined;
}

/* ------------------------------------------------------------- list filters */

type Params = Readonly<Record<string, string | string[] | undefined>>;

function one(params: Params, name: string): string | undefined {
  const raw = params[name];
  const text = typeof raw === 'string' ? raw.trim() : '';
  return text.length === 0 ? undefined : text;
}

function idParam(params: Params, name: string): string | undefined {
  const value = one(params, name);
  return value !== undefined && IdSchema.safeParse(value).success ? value : undefined;
}

function member<T extends string>(list: readonly T[], value: string | undefined): T | undefined {
  return list.find((entry) => entry === value);
}

/** The registry's GET filters; anything unreadable is dropped, never sent. */
export function partnerFilterOf(params: Params): {
  readonly state?: PartnerState;
  readonly kind?: PartnerKind;
  readonly after?: string;
} {
  const state = member(PARTNER_STATES, one(params, 'state'));
  const kind = member(PARTNER_KINDS, one(params, 'kind'));
  const after = idParam(params, 'after');
  return {
    ...(state === undefined ? {} : { state }),
    ...(kind === undefined ? {} : { kind }),
    ...(after === undefined ? {} : { after }),
  };
}

export function conversionFilterOf(params: Params): {
  readonly partnerId?: string;
  readonly state?: AffiliateConversionState;
  readonly after?: string;
} {
  const partnerId = idParam(params, 'partnerId');
  const state = member(AFFILIATE_CONVERSION_STATES, one(params, 'state'));
  const after = idParam(params, 'after');
  return {
    ...(partnerId === undefined ? {} : { partnerId }),
    ...(state === undefined ? {} : { state }),
    ...(after === undefined ? {} : { after }),
  };
}

/** Whether a typed partner id filter was dropped as unreadable — said, never silently ignored. */
export function droppedPartnerId(params: Params): boolean {
  return one(params, 'partnerId') !== undefined && idParam(params, 'partnerId') === undefined;
}
