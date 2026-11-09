/**
 * How a Canva connection ended, as the callback lands it (`?canva=`,
 * TASK-234): a closed list read from the address bar, so a hand-edited value
 * draws nothing rather than a sentence nobody's connection earned.
 */

export const CANVA_OUTCOMES = ['connected', 'failed', 'cancelled'] as const;
export type CanvaOutcome = (typeof CANVA_OUTCOMES)[number];

export function canvaOutcomeOf(value: string | string[] | undefined): CanvaOutcome | null {
  return typeof value === 'string' && (CANVA_OUTCOMES as readonly string[]).includes(value)
    ? (value as CanvaOutcome)
    : null;
}
