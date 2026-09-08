/**
 * Choosing what a `plan` denial points at — PDD §6's `deny('plan', ent.upgradePath)`.
 *
 * A pure function, so the rule is testable without a database and so it reads
 * as the one paragraph it is.
 *
 * **Two ways to answer, and the administrator's own ladder wins.** Feature map
 * §29 gives the plan builder an "upgrade path" field, which is the operator
 * saying "from Plus, the next step is Boost". Where that chain has been filled
 * in, following it from a plan the account already holds gives the answer the
 * business actually wants shown — the next rung, not the most expensive rung
 * that happens to include the capability.
 *
 * **The fallback is the cheapest plan that grants it.** With no chain
 * configured — which is the shipped state, because the catalogue seeds no
 * `upgrade_path` — there is still a useful answer: of the active plans for this
 * audience that grant the capability, the least expensive. Prices are compared
 * by nominal minor-unit amount, which is only meaningful within one currency;
 * that is acceptable here and nowhere else, because this value is a *pointer
 * for the client* — "offer them this plan" — and never a quote. Nothing is
 * charged from it. Ties and unpriced drafts break by slug, so the answer is
 * stable across requests rather than depending on row order.
 *
 * **It can answer nothing.** On a fresh database no plan grants anything, so
 * the denial is `{reason: 'plan'}` with no `upgradePath` — and the client hides
 * or prompts without naming a plan. An `upgradePath` invented to fill the field
 * would send somebody to a checkout that does not grant what they clicked.
 */

/** The slice of a `plans` row this needs. */
export interface UpgradeCandidate {
  readonly id: string;
  readonly slug: string;
  /** Minor units, or `null` for a plan with no price. */
  readonly priceAmount: number | null;
  /** `plans.upgrade_path` — the next rung the administrator named. */
  readonly upgradePath: string | null;
}

/** How far the chain is followed before giving up. */
const MAX_CHAIN_DEPTH = 10;

/**
 * The plan to offer, as a slug, or `undefined` when nothing grants the key.
 *
 * @param heldPlanIds the plans the account already holds, in no particular order
 * @param granting every active plan of the account's audience that grants the key
 * @param byId every active plan of the audience, so the chain can be walked
 */
export function chooseUpgradePath(
  heldPlanIds: readonly string[],
  granting: readonly UpgradeCandidate[],
  byId: ReadonlyMap<string, UpgradeCandidate>,
): string | undefined {
  if (granting.length === 0) return undefined;

  const grantingIds = new Set(granting.map((plan) => plan.id));

  /*
   * The ladder first. Each held plan is walked outward one rung at a time and
   * the *nearest* granting plan across all of them wins, so an account holding
   * both Plus and an add-on is offered whichever is one step away rather than
   * whichever happens to be listed first.
   */
  let frontier = heldPlanIds.filter((id) => byId.has(id));
  const seen = new Set(frontier);

  for (let depth = 0; depth < MAX_CHAIN_DEPTH && frontier.length > 0; depth += 1) {
    const next: string[] = [];
    for (const id of frontier) {
      const step = byId.get(id)?.upgradePath;
      // `seen` also terminates a chain an administrator has made circular,
      // which the database cannot prevent and which would otherwise be an
      // infinite loop inside a request.
      if (step == null || seen.has(step)) continue;
      seen.add(step);
      if (grantingIds.has(step)) return byId.get(step)?.slug;
      next.push(step);
    }
    frontier = next;
  }

  // The fallback. `toSorted` rather than `sort`: `granting` is the caller's
  // array and reordering it would be a side effect nobody asked for.
  const cheapest = granting.toSorted(compareByPriceThenSlug);
  return cheapest[0]?.slug;
}

/** Unpriced plans sort last: a draft with no price is the least useful thing to offer. */
function compareByPriceThenSlug(left: UpgradeCandidate, right: UpgradeCandidate): number {
  if (left.priceAmount !== right.priceAmount) {
    if (left.priceAmount === null) return 1;
    if (right.priceAmount === null) return -1;
    return left.priceAmount - right.priceAmount;
  }
  return left.slug.localeCompare(right.slug);
}
