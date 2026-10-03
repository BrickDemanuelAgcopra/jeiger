/**
 * What the phone says about a call (`SOC-3`; TASK-104d).
 *
 * The phone has no message catalogue, so these are the web's English
 * (`apps/web/messages/en.json` → `calls`), word for word where the screen is
 * the same. Every table is **total by type** — `satisfies Record<…, …>` over
 * the contracts' unions — so a new refusal or outcome in `@jeiger/contracts` is
 * a compile error here until it has a sentence, rather than a blank line on a
 * call screen.
 */

import type { CallMedia, CallOutcome, CallProblem } from '@jeiger/contracts';

export const SOMEONE = 'Someone';

export const CALL_REFUSAL_COPY = {
  flag: "Calls aren't available where you are.",
  not_found: 'That call or conversation could not be found.',
  not_callable: 'Calls are only possible in a one-to-one conversation.',
  blocked: "You can't call this person.",
  restricted: "Your account can't make calls right now.",
  locked: "You can't call in this conversation yet.",
  no_reply: 'You can call once they have written to you here.',
  video_off: "Video calls aren't available where you are. Try a voice call.",
  quota: "You've reached today's call limit.",
  busy: "You're already in a call.",
  wrong_party: 'Only the person being called can answer.',
  call_ended: 'This call has already ended.',
  not_ringing: 'This call is no longer ringing.',
  not_active: 'This call is no longer connected.',
  invalid: 'Check the report and try again.',
  throttled: "You've sent too many reports today.",
  rtc_unavailable: "Calling isn't available right now.",
  unavailable: "Calling isn't available right now. Try again later.",
  other: 'Something went wrong. Try again.',
} as const satisfies Record<CallProblem, string>;

/** How a call that ended on this phone reads, from this side (`callOutcomeOf`). */
export const CALL_ENDED_COPY = {
  live: () => 'The call is still going.',
  answered: () => 'Call ended.',
  missed: () => 'Missed call.',
  no_answer: () => 'No answer.',
  cancelled: () => 'You cancelled the call.',
  declined: () => 'The call was declined.',
  busy: (name: string) => `${name} is on another call.`,
  reported: () => 'The call was reported and ended.',
  failed: () => 'The call could not connect.',
} as const satisfies Record<CallOutcome, (name: string) => string>;

/** A history row's outcome. */
export const CALL_OUTCOME_COPY = {
  live: 'In progress',
  answered: 'Answered',
  missed: 'Missed',
  no_answer: 'No answer',
  cancelled: 'Cancelled',
  declined: 'Declined',
  busy: 'Busy',
  reported: 'Reported',
  failed: "Couldn't connect",
} as const satisfies Record<CallOutcome, string>;

export const CALL_KIND_COPY = {
  outgoing: { audio: 'Outgoing voice call', video: 'Outgoing video call' },
  incoming: { audio: 'Incoming voice call', video: 'Incoming video call' },
} as const satisfies Record<'outgoing' | 'incoming', Record<CallMedia, string>>;

export const CALL_COPY = {
  buttons: {
    voice: 'Call',
    video: 'Video',
    voiceLabel: (name: string) => `Voice call ${name}`,
    videoLabel: (name: string) => `Video call ${name}`,
  },
  incoming: {
    title: { audio: 'Incoming voice call', video: 'Incoming video call' },
    from: (name: string) => `${name} is calling you.`,
    accept: 'Accept',
    decline: 'Decline',
  },
  screen: {
    with: {
      audio: (name: string) => `Voice call with ${name}`,
      video: (name: string) => `Video call with ${name}`,
    },
    ringing: 'Ringing…',
    connecting: 'Connecting…',
    connected: 'Connected.',
    counterpartLeft: (name: string) => `${name} has left the call.`,
    endsAt: (time: string) => `This call ends at ${time}.`,
    hangUp: 'Hang up',
    cancel: 'Cancel',
    report: 'Report',
    close: 'Close',
    answeredFor: (duration: string) => `Call ended · ${duration}`,
  },
  report: {
    heading: 'Report this call',
    explain:
      'A moderator sees who called whom, when and for how long — never what was said. Reporting ends the call.',
    reason: 'Reason',
    note: 'Anything else we should know (optional)',
    noteRequired: 'What happened?',
    submit: 'Report and end',
    cancel: 'Cancel',
    done: 'Thanks — the call was reported.',
  },
  history: {
    title: 'Calls',
    empty: 'No calls yet.',
    emptyHint: 'Calls you make and receive in a conversation appear here.',
    stale: 'That page of calls is no longer available.',
    more: 'Older calls',
    open: 'Calls',
    openLabel: 'Your calls',
    openThread: (name: string) => `Open the conversation with ${name}`,
  },
} as const;
