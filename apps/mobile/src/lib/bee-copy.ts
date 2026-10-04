/**
 * Bee's sentences on the phone (TASK-105e · `DATE-7`), worded as the web's
 * `messages/en.json` `dating.bee` section words them, so one proposal reads
 * the same on both. The phone has no message catalogue; tables keyed by a
 * contracts union are total `Record`s, so a new step, reason or why fails the
 * typecheck here instead of rendering a raw key.
 */

import type { BeeProposalPage, BeeProposalStep, BeeWhy } from '@jeiger/contracts';

export const BEE_COPY = {
  title: 'Dates powered by Bee',
  intro: 'Bee proposes a few people a day from your answers. No swiping.',
  unavailable: 'Bee cannot be shown right now.',
  notOffered: 'Bee is an invite-only pilot, and it is not open to you here.',
  backToPeople: 'Back to People',
  how: {
    heading: 'How Bee works',
    points: [
      'You answer a few questions by choosing options. Bee never asks you to write about yourself.',
      'Once a day, Bee proposes a few people who are also in the pilot, chosen from both of your answers.',
      'Accept or decline each one. When you both accept, it is a match and you can chat.',
      "Neither of you sees the other's answers, or whether they said yes, until you both accept.",
    ],
  },
  questionnaire: {
    heading: 'Your answers',
    none: 'Bee has no questions yet, so it cannot propose anybody.',
    required: 'Required',
    optional: 'Optional',
    scaleHint: (min: number, max: number) =>
      `${String(min)} is the least, ${String(max)} the most.`,
    missing: (count: number) =>
      count === 1
        ? '1 required question is unanswered.'
        : `${String(count)} required questions are unanswered.`,
    nothingPicked: 'Answer at least one question.',
    unreadable: 'Those answers could not be read.',
    refused: 'Your answers could not be saved.',
    save: 'Save answers',
    saved: 'Your answers are saved.',
    complete: 'Your answers are complete, so Bee can propose people to you.',
    incomplete: 'Answer every required question and Bee will start proposing people.',
  },
  proposals: {
    heading: "Bee's proposals",
    none: 'Nobody to propose today. Bee looks again tomorrow.',
    answerBy: (at: string) => `Answer by ${at}.`,
    accept: (name: string) => `Accept ${name}`,
    decline: (name: string) => `Decline ${name}`,
    toMatches: 'See your matches',
    someone: 'Someone',
    refused: 'That answer could not be sent.',
  },
  invite: {
    heading: "You're invited to try Bee",
    body: 'Bee proposes people to you from your answers to a few questions. No swiping.',
    start: "Answer Bee's questions",
    open: "See Bee's proposals",
  },
} as const;

/** Why there is nothing to draw, by the page's own reason. */
export const BEE_PAGE_REASON_COPY = {
  questionnaire_incomplete: 'Answer every required question first.',
  no_location:
    'Bee looks for people near you, and your profile has no location. Set your home city in your profile.',
} as const satisfies Record<NonNullable<BeeProposalPage['reason']>, string>;

/** What a card without buttons says (`beeProposalStepOf`). */
export const BEE_STEP_COPY = {
  waiting: (name: string) => `You said yes. Waiting for ${name}.`,
  matched: (name: string) => `You and ${name} matched.`,
  declined: () => 'This proposal is closed.',
  expired: () => 'This proposal expired before you both answered.',
} as const satisfies Record<Exclude<BeeProposalStep, 'answer'>, (name: string) => string>;

/** Why Bee chose somebody (`beeWhyOf`), or nothing. */
export function beeWhySentence(why: BeeWhy): string | null {
  if (why === null) return null;
  return why.kind === 'model' ? `Bee: ${why.reason}` : 'Proposed because your answers are alike.';
}

/** "4 Oct 2026, 14:30" — the answer-by instant, in the phone's own zone and language. */
export function beeAnswerByLabel(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
