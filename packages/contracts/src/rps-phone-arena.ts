/**
 * What the phone's app and the arena page it hosts say to each other (TASK-302,
 * PRD §12 q1505).
 *
 * The page is the website's own arena, built into the app and played offline in
 * a web view, so both sides of this are ours. The app sends one whole state at
 * a time; the page answers only that it is ready, or that this device cannot
 * draw it. Nothing here is a credential, and the only pick in it that is not
 * public is the viewer's own, on the viewer's own screen.
 */
import { z } from 'zod';

import type { SeatView } from './rps-face-off.js';
import type { SceneMood } from './rps-projection.js';
import type { RpsHandKind } from './rps-view-state.js';

/** What the room is painted with; a `null` glow is the arena's own. */
export interface PhoneArenaScene {
  readonly skin: {
    readonly id: string;
    readonly floor: string;
    readonly grid: string;
    readonly accent: string;
    readonly glow: string | null;
  };
  readonly hands: { readonly me: string | null; readonly opponent: string | null };
  readonly ring: number | null;
  readonly urgent: boolean;
  readonly mood: SceneMood;
}

export interface PhoneArenaSeats {
  readonly me: SeatView;
  readonly opponent: SeatView;
}

export interface PhoneArenaState {
  readonly scene: PhoneArenaScene;
  /** What each seat does between rounds. */
  readonly live: PhoneArenaSeats;
  /** This viewer's choice before the Commit; `null` once it is sealed. */
  readonly picked: RpsHandKind | null;
  readonly armed: boolean;
  /** The decided cycle being played, seat by seat; `null` between rounds. */
  readonly round: { readonly cycleNo: number; readonly seats: PhoneArenaSeats } | null;
}

/** Everything the page may say. Anything else is ignored. */
export const PhoneArenaEventSchema = z.object({ type: z.enum(['ready', 'failed']) }).strict();
export type PhoneArenaEvent = z.infer<typeof PhoneArenaEventSchema>;
