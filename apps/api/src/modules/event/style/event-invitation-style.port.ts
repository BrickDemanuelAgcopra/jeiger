/**
 * `EVENT_INVITATION_STYLE` — an event's Invitation Style colours, for the
 * modules that draw outside the event module (TASK-172 · `EVT-15`): the
 * cost-share invitation email's banner.
 *
 * One narrow question, so nothing outside learns the style's rules: the
 * colours, resolved and with the text colour computed (AA by construction),
 * or `null` — no style, not a Meetup, or `invitation_style` off — in which
 * case the email looks as it always did.
 */

export const EVENT_INVITATION_STYLE = Symbol.for('jeiger.event.invitation-style');

export interface InvitationStyleColours {
  readonly background: string;
  readonly foreground: string;
  readonly accent: string;
}

export interface EventInvitationStylePort {
  coloursFor(eventId: string): Promise<InvitationStyleColours | null>;
}
