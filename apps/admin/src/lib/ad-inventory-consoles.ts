/**
 * Advertising ▸ Placements ▸ Syndication and ▸ Email — the consoles' pure
 * vocabulary (TASK-106n · `MON-3`; feature map §39 "Syndicated / off-platform
 * advertising" and "Email & newsletter advertising", §40 Advertising;
 * ADR-166). §40 gives neither a node, so both are pages under Placements —
 * the inventory manager §26 names — rather than invented children.
 *
 * Every control is derived from the contracts' tables, so a button exists
 * only where the service would accept it:
 *
 * - a network's activate/retire from `canTransitionAdNetwork`, activate also
 *   waiting on its adapter being installed in this process (the service's
 *   `no_adapter`), which `activateWaits` says; its adapter edited only while
 *   a draft and nothing edited once retired (`invalid_transition`);
 * - a booking's approve/reject from `canTransitionEmailBooking` (cancelling is
 *   the business's); reject needs a note (`EmailAdRejectionSchema`);
 * - a slot's open/close as a small table: the service writes any status it is
 *   sent, so the console offers only the moves a document names (PRD §12
 *   q1151).
 *
 * `test/unit/ad-inventory-consoles.test.ts` sweeps each in both directions.
 *
 * Pure: no `server-only`, so the test and the Client Components import it.
 */

import {
  EMAIL_AD_BOOKING_STATUSES,
  EmailAdRejectionSchema,
  canTransitionAdNetwork,
  canTransitionEmailBooking,
  type AdNetwork,
  type AdNetworkStatus,
  type EmailAdBookingStatus,
  type EmailAdSlotDay,
  type EmailAdSlotStatus,
} from '@jeiger/contracts';

/* -------------------------------------------------------------------- paths */

export const PLACEMENTS_PATH = '/advertising/placements';
export const SYNDICATION_PATH = `${PLACEMENTS_PATH}/syndication`;
export const EMAIL_ADS_PATH = `${PLACEMENTS_PATH}/email`;

/* ----------------------------------------------------------------- networks */

export type NetworkMove = 'activate' | 'retire';

const MOVE_TARGET: Readonly<Record<NetworkMove, AdNetworkStatus>> = {
  activate: 'active',
  retire: 'retired',
};

export const NETWORK_MOVE_LABELS: Readonly<
  Record<NetworkMove, { readonly label: string; readonly effect: string }>
> = {
  activate: {
    label: 'Activate',
    effect: 'Opted-in campaigns are carried to it by the next sweep.',
  },
  retire: {
    label: 'Retire',
    effect: 'For good: every campaign at it is withdrawn by the next sweep.',
  },
};

export const NETWORK_STATUS_TONES: Readonly<
  Record<AdNetworkStatus, 'success' | 'warning' | 'neutral'>
> = { draft: 'warning', active: 'success', retired: 'neutral' };

/**
 * The moves to draw for one network. The machine allows `draft → active`,
 * but the service refuses it (`no_adapter`) unless the network's adapter is
 * installed in this process, so Activate is drawn only then.
 */
export function networkMovesToDraw(network: Pick<AdNetwork, 'status' | 'adapterRegistered'>): {
  readonly moves: readonly NetworkMove[];
  readonly activateWaits: boolean;
} {
  const allowed = (['activate', 'retire'] as const).filter((move) =>
    canTransitionAdNetwork(network.status, MOVE_TARGET[move]),
  );
  if (!allowed.includes('activate') || network.adapterRegistered) {
    return { moves: allowed, activateWaits: false };
  }
  return { moves: allowed.filter((move) => move !== 'activate'), activateWaits: true };
}

/** What a network's edit may change (`SyndicationService.updateNetwork`). */
export function networkEditable(status: AdNetworkStatus): {
  readonly name: boolean;
  readonly adapter: boolean;
} {
  return { name: status !== 'retired', adapter: status === 'draft' };
}

/* -------------------------------------------------------------------- slots */

export type SlotMove = 'open' | 'close' | 'reopen';

/**
 * The moves a document names for a slot: a draft is opened, an open slot
 * closed, a closed one reopened. Returning a slot to `draft` is not offered
 * (q1151).
 */
const SLOT_MOVES: Readonly<Record<EmailAdSlotStatus, readonly SlotMove[]>> = {
  draft: ['open'],
  open: ['close'],
  closed: ['reopen'],
};

export const SLOT_MOVE_TARGET: Readonly<Record<SlotMove, EmailAdSlotStatus>> = {
  open: 'open',
  close: 'closed',
  reopen: 'open',
};

export const SLOT_MOVE_LABELS: Readonly<
  Record<SlotMove, { readonly label: string; readonly effect: string }>
> = {
  open: { label: 'Open', effect: 'Sold and filled from now on.' },
  close: {
    label: 'Close',
    effect: 'Filled in no email and takes no booking; bookings keep their terms.',
  },
  reopen: { label: 'Reopen', effect: 'Sold and filled again.' },
};

export function slotMovesFor(status: EmailAdSlotStatus): readonly SlotMove[] {
  return SLOT_MOVES[status];
}

/* ----------------------------------------------------------------- bookings */

export type BookingDecision = 'approve' | 'reject';

const DECISION_TARGET: Readonly<Record<BookingDecision, EmailAdBookingStatus>> = {
  approve: 'approved',
  reject: 'rejected',
};

export const BOOKING_DECISION_LABELS: Readonly<
  Record<BookingDecision, { readonly label: string; readonly effect: string }>
> = {
  approve: {
    label: 'Approve',
    effect: 'It fills its slot from its first day, up to its sends.',
  },
  reject: { label: 'Reject', effect: 'It never fills. The business reads the note.' },
};

/** The administrator's decisions allowed from a status (cancelling is the business's). */
export function bookingDecisionsFor(status: EmailAdBookingStatus): readonly BookingDecision[] {
  return (['approve', 'reject'] as const).filter((decision) =>
    canTransitionEmailBooking(status, DECISION_TARGET[decision]),
  );
}

/** Whether a decision must carry a note — read from the write schema. */
export function decisionNeedsNote(decision: BookingDecision): boolean {
  return decision === 'reject' && !EmailAdRejectionSchema.safeParse({ note: '' }).success;
}

export const BOOKING_STATUS_TONES: Readonly<
  Record<EmailAdBookingStatus, 'success' | 'warning' | 'danger' | 'neutral'>
> = { in_review: 'warning', approved: 'success', rejected: 'danger', cancelled: 'neutral' };

/* ------------------------------------------------------------------ reports */

/** The longest window either report reads (the controllers' `REPORT_MAX_DAYS`). */
export const REPORT_MAX_DAYS = 366;
const DAY_MS = 86_400_000;

function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/**
 * A report's window from the address bar: two UTC days, `from` ≤ `to`, at
 * most {@link REPORT_MAX_DAYS} apart; anything else is the last 30 days
 * ending today, and `adjusted` says so.
 */
export function reportWindowOf(
  fromParam: unknown,
  toParam: unknown,
  now: Date,
): { readonly from: string; readonly to: string; readonly adjusted: boolean } {
  const fallback = { from: utcDay(new Date(now.getTime() - 29 * DAY_MS)), to: utcDay(now) };
  const day = /^\d{4}-\d{2}-\d{2}$/u;
  if (typeof fromParam !== 'string' && typeof toParam !== 'string') {
    return { ...fallback, adjusted: false };
  }
  if (
    typeof fromParam !== 'string' ||
    typeof toParam !== 'string' ||
    !day.test(fromParam) ||
    !day.test(toParam)
  ) {
    return { ...fallback, adjusted: true };
  }
  const from = Date.parse(`${fromParam}T00:00:00Z`);
  const to = Date.parse(`${toParam}T00:00:00Z`);
  const days = (to - from) / DAY_MS + 1;
  if (
    !Number.isFinite(days) ||
    days < 1 ||
    days > REPORT_MAX_DAYS ||
    utcDay(new Date(from)) !== fromParam ||
    utcDay(new Date(to)) !== toParam
  ) {
    return { ...fallback, adjusted: true };
  }
  return { from: fromParam, to: toParam, adjusted: false };
}

export interface SlotTotals {
  readonly considered: number;
  readonly filled: number;
  readonly suppressedPremium: number;
  readonly capped: number;
  readonly unfilled: number;
  readonly clicks: number;
}

/** A slot's days summed. */
export function slotTotals(days: readonly EmailAdSlotDay[], slotId: string): SlotTotals {
  return days
    .filter((day) => day.slotId === slotId)
    .reduce<SlotTotals>(
      (sum, day) => ({
        considered: sum.considered + day.considered,
        filled: sum.filled + day.filled,
        suppressedPremium: sum.suppressedPremium + day.suppressedPremium,
        capped: sum.capped + day.capped,
        unfilled: sum.unfilled + day.unfilled,
        clicks: sum.clicks + day.clicks,
      }),
      { considered: 0, filled: 0, suppressedPremium: 0, capped: 0, unfilled: 0, clicks: 0 },
    );
}

/** A fill rate as text, or a dash when nothing was considered — never 0 % of nothing. */
export function fillRateText(totals: Pick<SlotTotals, 'considered' | 'filled'>): string {
  return totals.considered === 0
    ? '—'
    : `${((totals.filled / totals.considered) * 100).toFixed(1)}%`;
}

/* ----------------------------------------------------------------- outcomes */

/** The outcomes a redirect lands with (`?done=`) — a closed list, the P52 rule. */
export const AD_INVENTORY_OUTCOMES = {
  network_added: 'Added as a draft. It runs nothing until it is activated.',
  network_saved: 'Saved.',
  network_activated: 'Active. Opted-in campaigns are carried to it by the next sweep.',
  network_retired: 'Retired. Every campaign at it is withdrawn by the next sweep.',
  slot_added: 'Added as a draft. It is neither sold nor filled until it is opened.',
  slot_saved: 'Saved.',
  slot_opened: 'Open. It is sold and filled.',
  slot_closed: 'Closed. It is filled in no email and takes no booking.',
  approved: 'Approved. It fills its slot from its first day.',
  rejected: 'Rejected. The business reads the note.',
} as const;
export type AdInventoryOutcome = keyof typeof AD_INVENTORY_OUTCOMES;

export const OUTCOME_OF_NETWORK_MOVE: Readonly<Record<NetworkMove, AdInventoryOutcome>> = {
  activate: 'network_activated',
  retire: 'network_retired',
};

export const OUTCOME_OF_SLOT_MOVE: Readonly<Record<SlotMove, AdInventoryOutcome>> = {
  open: 'slot_opened',
  close: 'slot_closed',
  reopen: 'slot_opened',
};

export const OUTCOME_OF_DECISION: Readonly<Record<BookingDecision, AdInventoryOutcome>> = {
  approve: 'approved',
  reject: 'rejected',
};

export function adInventoryOutcomeOf(value: unknown): AdInventoryOutcome | undefined {
  return typeof value === 'string' && Object.hasOwn(AD_INVENTORY_OUTCOMES, value)
    ? (value as AdInventoryOutcome)
    : undefined;
}

/* ------------------------------------------------------------- list filters */

/** The bookings list's GET filter and offset; anything unreadable is dropped. */
export function bookingFilterOf(params: Readonly<Record<string, string | string[] | undefined>>): {
  readonly status?: EmailAdBookingStatus;
  readonly offset: number;
} {
  const status = EMAIL_AD_BOOKING_STATUSES.find((entry) => entry === params['status']);
  const raw = params['offset'];
  const offset = typeof raw === 'string' && /^\d{1,6}$/u.test(raw) ? Number(raw) : 0;
  return { ...(status === undefined ? {} : { status }), offset };
}
