/**
 * Organizer verification's screen vocabulary (TASK-094b · `VER-2`; PRD §12 q436).
 *
 * Out of `server-only` so the unit suite can hold it to the contracts: the
 * document limit is the submit schema's own constant, so the picker cannot
 * offer an eleventh file the API would refuse.
 */

import { VERIFICATION_DOCUMENTS_MAX } from '@jeiger/contracts';

/**
 * Below `/settings/verification` — the page every verification notice lands
 * on — because feature map §30 files organizer verification beside the person
 * kinds and the web has no organizer hub to put it in (q436).
 */
export const ORGANIZER_VERIFICATION_PATH = '/settings/verification/organizer';

/** How many documents one request carries — the submit schema's own bound. */
export const ORGANIZER_DOCUMENTS_MAX = VERIFICATION_DOCUMENTS_MAX;
