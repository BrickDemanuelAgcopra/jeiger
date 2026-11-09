/**
 * Design with Canva (TASK-177 · `EVT-18`; PRD §12 q1269, q1286; PDD §8.13).
 *
 * A host connects their Canva account (OAuth authorization code with PKCE),
 * opens a 1080×1080 design for an event's poster, and brings the export back
 * as the event's cover. These are the shapes the web and the API share; the
 * tokens never leave the API.
 *
 * `CANVA_CONNECTION_STATUSES` is written into a CHECK constraint (`${list(X)}`):
 * change it only with a migration (`check-catalogues.test.ts`).
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';

export const CANVA_CONNECTION_STATUSES = ['connected', 'reconnect'] as const;
export const CanvaConnectionStatusSchema = z.enum(CANVA_CONNECTION_STATUSES);
export type CanvaConnectionStatus = z.infer<typeof CanvaConnectionStatusSchema>;

/** The side of the square design opened in Canva, and of its export (EVT-18). */
export const CANVA_DESIGN_PX = 1080;

/** `GET /me/canva`. */
export const CanvaStatusSchema = z
  .object({
    /** Flag on, a client id and a deployed secret, and an allowed redirect URI. */
    available: z.boolean(),
    connected: z.boolean(),
    status: CanvaConnectionStatusSchema.nullable(),
    /** The connected Canva account's display name, when Canva gave one (TASK-234). */
    displayName: z.string().min(1).max(200).nullable(),
  })
  .strict();
export type CanvaStatus = z.infer<typeof CanvaStatusSchema>;

/** `POST /me/canva/connect`: where to come back to once connected. */
export const CanvaConnectSchema = z.object({ eventId: IdSchema.optional() }).strict();
export type CanvaConnect = z.infer<typeof CanvaConnectSchema>;

export const CanvaConnectStartSchema = z
  .object({ authorizationUrl: z.url(), expiresAt: IsoDateTimeSchema })
  .strict();
export type CanvaConnectStart = z.infer<typeof CanvaConnectStartSchema>;

/** `POST /me/canva/callback`: what Canva redirected the browser with. */
export const CanvaCallbackSchema = z
  .object({
    code: z.string().min(1).max(2_048),
    state: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
  })
  .strict();
export type CanvaCallback = z.infer<typeof CanvaCallbackSchema>;

export const CanvaCallbackResultSchema = z.object({ eventId: IdSchema.nullable() }).strict();
export type CanvaCallbackResult = z.infer<typeof CanvaCallbackResultSchema>;

/** `POST /events/:eventId/canva/design`. */
export const CanvaDesignOpenSchema = z.object({ editUrl: z.url() }).strict();
export type CanvaDesignOpen = z.infer<typeof CanvaDesignOpenSchema>;
