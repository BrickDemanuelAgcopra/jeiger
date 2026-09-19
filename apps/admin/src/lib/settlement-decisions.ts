/**
 * What each Money ▸ Cost-Share Settlements decision says once it is done (P77).
 *
 * Every decision changes which controls the settlement page offers — a released
 * hold removes "Release hold", a refund or cancel closes the settlement — so the
 * form that asked is unmounted by the re-render its own success causes. The
 * action therefore redirects with `?done=<decision>` (the P52 rule) and the page
 * renders the sentence from this closed list; anything else in the query is
 * ignored.
 */

export const SETTLEMENT_DECISIONS = ['release', 'payout', 'refund', 'cancel'] as const;
export type SettlementDecision = (typeof SETTLEMENT_DECISIONS)[number];

export const SETTLEMENT_DECISION_DONE: Readonly<Record<SettlementDecision, string>> = {
  release: 'Hold released.',
  payout: 'Payout attempted — the payout state below says how it went.',
  refund: 'Refunds issued — each share says whether its money went back.',
  cancel: 'Settlement cancelled.',
};

/** The decision a `?done=` value names, or `null` for anything off the list. */
export function settlementDecisionDone(value: unknown): SettlementDecision | null {
  return (SETTLEMENT_DECISIONS as readonly unknown[]).includes(value)
    ? (value as SettlementDecision)
    : null;
}
