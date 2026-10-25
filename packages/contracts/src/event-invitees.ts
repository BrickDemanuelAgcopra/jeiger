/**
 * The in-app invitee picker (TASK-170 · `EVT-11`, `EVT-6`; PRD §12 q1266).
 *
 * `EventParticipantWriteSchema` has always taken a `userId`, and the in-app
 * invitation (`/events/:id/invitation`, the `/i` signed-in redirect) finds a
 * participant by `user_id` alone — but no surface ever sent one, so somebody
 * with an account was invited as a stranger. The picker is that surface:
 * `GET /events/:eventId/invitee-suggestions` names people the organizer
 * already knows, and the form sends the chosen account's id.
 *
 * A suggestion is an id, a display name and **which sources named it** —
 * never an address, a number or a photo. Who may appear is the owning
 * modules' answer (`InviteeSourceRegistry`); this file only says what the
 * wire carries.
 */

import { z } from 'zod';

import { IdSchema } from './primitives.js';

/** Where a suggestion came from, in the order the picker explains them. */
export const INVITEE_SOURCES = ['friends', 'past_guests', 'group_members'] as const;
export const InviteeSourceSchema = z.enum(INVITEE_SOURCES);
export type InviteeSource = z.infer<typeof InviteeSourceSchema>;

/** The longest search the picker sends. */
export const INVITEE_QUERY_MAX_LENGTH = 100;

export const InviteeSuggestionSchema = z
  .object({
    userId: IdSchema,
    displayName: z.string().min(1).max(120),
    sources: z.array(InviteeSourceSchema).min(1),
  })
  .strict();
export type InviteeSuggestion = z.infer<typeof InviteeSuggestionSchema>;

/**
 * `open` is the flag (`event_invitee_picker`) as the API resolved it for this
 * caller: closed, `items` is empty and the form keeps typed entry only.
 */
export const InviteeSuggestionListSchema = z
  .object({
    open: z.boolean(),
    items: z.array(InviteeSuggestionSchema),
  })
  .strict();
export type InviteeSuggestionList = z.infer<typeof InviteeSuggestionListSchema>;
