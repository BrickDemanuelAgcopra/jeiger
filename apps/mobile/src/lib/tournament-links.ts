/**
 * A tournament partner invitation's link on the phone (TASK-244i · PRD §12
 * q1366): the shape its token must have before the phone sends it anywhere.
 *
 * The API mints the token base64url from a CSPRNG and accepts 20–200
 * characters (`TournamentInvitationClaimSchema`); anything else in `?t=` is a
 * mangled or foreign link and is refused without a request.
 */

export const TOURNAMENT_INVITE_TOKEN = /^[A-Za-z0-9_-]{20,200}$/u;
