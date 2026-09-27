/**
 * How this app draws CMS content (P90b · `CMS-1`; ADR-116) — the pure half.
 *
 * No `server-only` and no imports from `lib/server`, so a Client Component
 * (the announcement banner) and a unit test can both read it. What a document
 * *says* is the API's; this file only decides where it goes on a page.
 *
 * TASK-094h moved every rule the phone applies too into `@jeiger/contracts`
 * (`cms-presentation.ts`, P56's rule) and this file re-exports them under
 * their old names, so no call site changed. What stays here is the web's own:
 * the consent form's field names.
 */

export {
  announcementDismissKey,
  cmsBandLayout,
  cmsPagePath,
  isSafeCmsPath,
  keyedByContent,
  legalDocumentsToAccept,
  legalKindOf,
  legalPath,
  legalVersionOf,
  legalVersionPath,
  type CmsBandLayout,
} from '@jeiger/contracts';

/**
 * The consent prompt's hidden fields — here rather than in the action file,
 * because a `'use server'` module may export only async functions. One name
 * for the form and the reader, so they cannot disagree.
 */
export const LEGAL_ACCEPT_FIELDS = { kind: 'kind', version: 'version' } as const;
