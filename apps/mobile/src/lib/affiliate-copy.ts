/**
 * A followed affiliate link in the phone's words (TASK-106s · `MON-4`) — the
 * web's English (`apps/web/messages/en.json` `affiliateLink.*`), because the
 * phone has no message catalogue (q853). One sentence per end, whatever the
 * cause, so a code cannot be probed (q1112).
 */

export const AFFILIATE_LINK_COPY = {
  heading: 'This link can’t be opened',
  ends: {
    unavailable: 'The link you followed is no longer active.',
    failed: 'We couldn’t open that link just now. Try it again in a moment.',
  },
  browse: 'Browse businesses instead',
} as const;
