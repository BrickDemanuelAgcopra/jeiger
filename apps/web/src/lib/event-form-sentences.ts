/**
 * One sentence per box for the event forms' zod refusals (TASK-130a), keyed by
 * the path each form binds with `errorFor` and applied by `fromZodWorded`.
 *
 * A plain module, not a `'use server'` one: those may export only async
 * functions, and these are read by the actions (`lib/participant-form.ts` is the
 * same arrangement, TASK-130). Each sentence says what the box takes, in the
 * words of its label, because the schema behind it refuses for one of a few
 * reasons and the person needs the fix rather than the rule.
 */

import { AD_CREATIVE_BODY_MAX, AD_CREATIVE_HEADLINE_MAX } from '@jeiger/contracts';

/** `buyBoost` → `boost-panel.tsx`. */
export const BOOST_SENTENCES: Readonly<Record<string, string>> = {
  'creative.headline': `Write a headline of up to ${AD_CREATIVE_HEADLINE_MAX} characters.`,
  'creative.body': `Keep the text to ${AD_CREATIVE_BODY_MAX} characters.`,
};

/** `saveRsvpSettings` → `rsvp-settings-form.tsx`. */
export const RSVP_SETTINGS_SENTENCES: Readonly<Record<string, string>> = {
  capacity: 'Capacity is a whole number from 1, or leave it empty for no limit.',
  maxGuests: 'Guests one person may bring is a whole number from 0.',
  opensAt: 'Choose a date and time for answers to open.',
  closesAt: 'Choose a date and time for answers to close.',
};

/** `saveTicketTier` → `ticket-catalogue.tsx`'s ticket type. */
export const TICKET_TIER_SENTENCES: Readonly<Record<string, string>> = {
  name: 'Give the ticket type a name of up to 120 characters.',
  description: 'Keep the description to 2,000 characters.',
  priceMinor: 'Enter the price as a number from 0, like 25 or 25.50.',
  quantity: 'How many exist is a whole number from 1 to 1,000,000, or leave it empty.',
  earlyBirdPriceMinor: 'Enter the early-bird price as a number from 0, like 20 or 20.50.',
  earlyBirdUntil: 'Choose a date and time for the early-bird price to end.',
  salesStartAt: 'Choose a date and time for sales to open.',
  salesEndAt: 'Choose a date and time for sales to close.',
  maxPerOrder: 'Most per order is a whole number from 1 to 100.',
};

/** `saveTicketPromo` → `ticket-catalogue.tsx`'s promo code. */
export const TICKET_PROMO_SENTENCES: Readonly<Record<string, string>> = {
  code: 'A code is 3 to 48 letters, numbers, - and _.',
  value: 'Enter a value above 0: a percentage up to 100, or an amount.',
  maxRedemptions: 'Times it may be used is a whole number from 1, or leave it empty.',
  maxPerUser: 'Times per person is a whole number from 1 to 100.',
  expiresAt: 'Choose a date and time for the code to expire.',
};
