/**
 * What each experiment arm renders on the web (TASK-105c · `FLAG-1`; PRD §12
 * q1076; ADR-160 §1).
 *
 * The tables moved to `@jeiger/contracts` (`experiment-arms.ts`) at TASK-105e,
 * when the phone needed the same answers; re-exported here under the names
 * the pages already import.
 */

export {
  LIKED_YOU_LAYOUTS,
  SUGGEST_A_DATE_OFFERED,
  likedYouLayoutOf,
  suggestADateOffered,
  type LikedYouLayout,
} from '@jeiger/contracts';
