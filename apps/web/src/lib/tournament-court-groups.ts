/**
 * TASK-246a (`TRN-6`; PRD §12 q1384): the organizer console's shared-floor court
 * groups, as boxes. One box per group, its courts separated by commas
 * ("Court 1, Court 2"); an empty box is no group. Read here — not in the
 * `'use server'` actions file — so the editor's test and the action agree on
 * the control name and the reading, and judged with the contracts'
 * `TournamentCourtGroupsSchema`, the same schema the API applies to the `PUT`.
 */

import { TournamentCourtGroupsSchema, type TournamentCourtGroups } from '@jeiger/contracts';

/** The name every group box carries; `FormData.getAll` reads them in order. */
export const COURT_GROUP_FIELD = 'courtGroup';

/** The error path of the box at `row` (its position on screen, empty boxes counted). */
export const courtGroupPath = (row: number): string => `${COURT_GROUP_FIELD}.${String(row)}`;

/** One box's courts: split on commas, trimmed, blanks dropped. */
export function courtLabelsOf(text: string): string[] {
  return text
    .split(',')
    .map((label) => label.trim())
    .filter((label) => label.length > 0);
}

/** A stored group as its box reads. */
export function courtGroupText(group: readonly string[]): string {
  return group.join(', ');
}

export type CourtGroupsRead =
  | { readonly ok: true; readonly groups: TournamentCourtGroups }
  | { readonly ok: false; readonly paths: readonly string[] };

/**
 * The boxes as the API's body, or the paths of the boxes that are wrong: a
 * group of fewer than two courts, a court twice in a group, a label over the
 * length limit, or more groups than the API takes.
 */
export function courtGroupsFromBoxes(boxes: readonly string[]): CourtGroupsRead {
  const rows = boxes
    .map((text, row) => ({ row, labels: courtLabelsOf(text) }))
    .filter((entry) => entry.labels.length > 0);
  const parsed = TournamentCourtGroupsSchema.safeParse(rows.map((entry) => entry.labels));
  if (parsed.success) return { ok: true, groups: parsed.data };
  const paths = new Set<string>();
  for (const issue of parsed.error.issues) {
    const index = issue.path[0];
    const entry = typeof index === 'number' ? rows[index] : undefined;
    // A refusal of the whole list (too many groups) lands on the last box.
    paths.add(courtGroupPath(entry?.row ?? Math.max(0, boxes.length - 1)));
  }
  return { ok: false, paths: [...paths] };
}
