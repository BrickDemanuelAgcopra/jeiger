/**
 * The permit form's reader and the words a permit's state is drawn with —
 * TASK-295 (`BIZ-12` D, PDD §8.15 D).
 *
 * No `'use server'` and nothing from `lib/server`: the Server Action reads the
 * form with {@link permitFileOf}, the client components draw chips with
 * {@link permitChipOf}, and the unit test holds both to the contracts' rules.
 *
 * The proofs are photos or scans: the media pipeline takes images (and video
 * and audio), never a PDF, so the uploader accepts `image/*` only.
 */

import {
  isPermitLive,
  PERMIT_LEVELS,
  PermitFileSchema,
  type Permit,
  type PermitFile,
  type PermitLevel,
} from '@jeiger/contracts';
import type { z } from 'zod';

/** What the uploader offers: the pipeline has no PDF. */
export const PERMIT_PROOF_ACCEPT = 'image/*';

/** The chip a permit (or the lack of one) is drawn with. */
export type PermitChip =
  'not_filed' | 'reviewing' | 'approved' | 'expired' | 'rejected' | 'cancelled';

/** `approved` past its date reads as `expired`; nothing filed reads as `not_filed`. */
export function permitChipOf(
  permit: Pick<Permit, 'status' | 'expiresOn' | 'permitKind'> | null,
  today: string,
): PermitChip {
  if (permit === null) return 'not_filed';
  if (permit.status === 'approved') return isPermitLive(permit, today) ? 'approved' : 'expired';
  return permit.status;
}

/** The badge tone of a chip. */
export function permitChipTone(chip: PermitChip): 'success' | 'warning' | 'danger' | 'neutral' {
  if (chip === 'approved') return 'success';
  if (chip === 'reviewing') return 'warning';
  if (chip === 'rejected' || chip === 'expired') return 'danger';
  return 'neutral';
}

/** A permit may be withdrawn while under review or approved — the API's rule. */
export function permitWithdrawable(permit: Pick<Permit, 'status'> | null): boolean {
  return permit !== null && (permit.status === 'reviewing' || permit.status === 'approved');
}

/** The level a form posted, or undefined for anything else. */
export function permitLevelOfForm(form: FormData): PermitLevel | undefined {
  const value = String(form.get('level') ?? '');
  return PERMIT_LEVELS.find((level) => level === value);
}

/**
 * The form as the API's `.strict()` filing schema reads it: the number as
 * typed (trimmed by the schema), the date box's `yyyy-mm-dd`, and every
 * uploaded proof id.
 */
export function permitFileOf(form: FormData): z.ZodSafeParseResult<PermitFile> {
  return PermitFileSchema.safeParse({
    permitKind: String(form.get('permitKind') ?? ''),
    number: String(form.get('number') ?? ''),
    expiresOn: String(form.get('expiresOn') ?? ''),
    proofMediaIds: form
      .getAll('proofMediaIds')
      .map(String)
      .filter((id) => id.length > 0),
  });
}

/** The box a refusal's path belongs to: `number`, `expiresOn`, `proofMediaIds` or the form. */
export function permitBoxOf(path: string): 'number' | 'expiresOn' | 'proofMediaIds' | 'form' {
  const head = path.split('.')[0] ?? '';
  if (head === 'number' || head === 'expiresOn' || head === 'proofMediaIds') return head;
  return 'form';
}
