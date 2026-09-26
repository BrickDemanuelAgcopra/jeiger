/**
 * `@jeiger/ui`'s `Select` has a `hint` and no `error` slot. A refusal naming
 * the field takes the hint's place, in the danger colour, so it is announced
 * through the same `aria-describedby` the hint already is.
 */
export function selectError(error: string | undefined, hint: React.ReactNode): React.ReactNode {
  return error === undefined ? hint : <span className="text-danger">{error}</span>;
}
