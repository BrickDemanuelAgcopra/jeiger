/**
 * The AI surfaces' sentences (P84f), worded as the web's `messages/en.json`
 * `events.plan`, `events.details.ai`, `gifts.ideas` and `profile.insights`
 * sections word them (P84e) — so one refusal reads the same on both.
 *
 * Every denial table is a **total** `Record<AiDenialStep, …>`, so a step added
 * to `AI_DENIAL_STEPS` fails the typecheck here rather than rendering a raw
 * key; `test/ai-copy.test.ts` sweeps the runtime list too. Nothing here names a
 * plan: the notice says *which step refused* (PDD §6), never what to buy.
 *
 * The event family has **no** denial table, and its absence is the quota:
 * `event.ai_generate` is spent by the guard before a model is asked, so the
 * route answers a draft or one 503 sentence and a screen that drew an upgrade
 * notice would be inventing a third outcome.
 */

import type { AiDenialStep } from '@jeiger/contracts';

export const AI_DESCRIPTION_COPY = {
  prompt: 'Describe the event in a sentence',
  button: 'Write a description for me',
  failed: 'A description could not be written just now. Please try again.',
} as const;

export const AI_PLAN_COPY = {
  title: 'Plan it with AI',
  description:
    'One ask suggests a venue, Theme products and a cost split. Nothing is saved — you choose what to keep.',
  prompt: 'Anything else the planner should know (optional)',
  button: 'Suggest a plan',
  nothingSaved: 'Nothing below has been saved. Apply what you want in the sections underneath.',
  venueHeading: 'Venue',
  themeHeading: 'Theme products',
  splitHeading: 'Cost split',
  failed:
    'No plan could be suggested just now. You can still choose a venue, products and a split yourself.',
} as const;

export const GIFT_IDEAS_COPY = {
  heading: (name: string): string => `Gift ideas for ${name}`,
  button: 'Suggest gift ideas',
  giftThis: (product: string): string => `Gift ${product}`,
  from: (business: string): string => `from ${business}`,
  unavailable: (name: string): string =>
    `No suggestions. Ideas come from what ${name} has made public — a shared Wishlist or their interests.`,
  failed: 'No suggestions could be found.',
  denied: {
    plan: 'Gift ideas are part of a paid plan.',
    mode: 'Gift ideas need a mode that is switched off on your account.',
    flag: 'Gift ideas are not available here yet.',
    geo: 'Gift ideas are not available in your region.',
  } satisfies Record<AiDenialStep, string>,
} as const;

export const PROFILE_INSIGHTS_COPY = {
  heading: 'How to improve this',
  advisory: 'Suggestions from AI. Nothing here changes your profile — you decide what to act on.',
  guidanceButton: 'Suggest improvements',
  photosButton: 'Check my photos',
  bestPhoto: 'Best photo:',
  noPhotos: 'Add a photo first.',
  unavailable: 'No suggestions are available right now.',
  guidanceFailed: 'No tips could be written just now.',
  photosFailed: 'Your photos could not be looked at just now.',
  denied: {
    plan: 'These suggestions are part of a paid plan.',
    mode: 'These suggestions need a mode that is switched off on your account.',
    flag: 'These suggestions are not available here yet.',
    geo: 'These suggestions are not available in your region.',
  } satisfies Record<AiDenialStep, string>,
} as const;
