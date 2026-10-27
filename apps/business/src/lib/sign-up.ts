/**
 * What the sign-up action and its form share (TASK-198). Outside the actions
 * file because a `'use server'` module may export only async functions.
 */

/** `code` of the refusal the form turns into "Sign in with that account" (PRD §12 q1305). */
export const EMAIL_TAKEN = 'email_taken';
