/**
 * What one tab knows about a call (`SOC-3`; TASK-104b).
 *
 * The reducer and its rules moved to `@jeiger/contracts` (`call-view.ts`) at
 * TASK-104d, because the phone follows a call by the same rules and a second
 * copy could decide differently — which ring a tab drops when another device
 * answers, when a client stops waiting and asks. They are re-exported here
 * under their old names, so no call site changed. What stays is the web's
 * own: the shape its SSE relay forwards a ring in.
 */

import { CallSchema } from '@jeiger/contracts';
import { z } from 'zod';

export {
  IDLE,
  askAtMs,
  callReducer,
  followedCall,
  qualityToSend,
  type CallEvent,
  type CallProblem,
  type CallRole,
  type CallState,
  type RoomFacts,
} from '@jeiger/contracts';

/** A ring as the relay forwards it: the call and the caller's display name. */
export const RelayedIncomingCallSchema = z
  .object({ call: CallSchema, callerName: z.string().nullable() })
  .strict();
export type RelayedIncomingCall = z.infer<typeof RelayedIncomingCallSchema>;
