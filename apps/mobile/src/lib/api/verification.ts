/**
 * Photo and ID verification — `VER-1` (P70 · TASK-070; P73 on the phone).
 *
 * The selfie is an ordinary media item with the private owner type
 * `verification` (`media.ts`), uploaded first; `POST /me/verification/photo`
 * then names it. An ID check answers a provider session whose URL the phone
 * opens in the system browser. Nothing is decided here: every attempt reaches
 * a person's queue until an administrator sets a threshold (P70).
 */

import {
  IdVerificationSessionSchema,
  MyVerificationSchema,
  OrganizerVerificationListSchema,
  OrganizerVerificationSchema,
  OrganizerVerificationSubmitSchema,
  PersonVerificationAttemptSchema,
  StartIdVerificationSchema,
  StartPhotoVerificationSchema,
  type IdDocumentType,
  type IdVerificationSession,
  type MyVerification,
  type OrganizerVerification,
  type OrganizerVerificationSubmit,
  type PersonVerificationAttempt,
} from '@jeiger/contracts';

import { api } from './client';

export async function myVerification(): Promise<MyVerification> {
  return api({ path: '/me/verification' }, MyVerificationSchema);
}

export async function startPhotoVerification(
  selfieMediaId: string,
): Promise<PersonVerificationAttempt> {
  const body = StartPhotoVerificationSchema.parse({ selfieMediaId });
  return api(
    { method: 'POST', path: '/me/verification/photo', body },
    PersonVerificationAttemptSchema,
  );
}

export async function startIdVerification(
  documentType: IdDocumentType,
): Promise<IdVerificationSession> {
  const body = StartIdVerificationSchema.parse({ documentType });
  return api({ method: 'POST', path: '/me/verification/id', body }, IdVerificationSessionSchema);
}

/**
 * `GET /me/verification/organizer` — `VER-2`'s requests about this account,
 * newest first (P70's projection: nobody's id but the reader's). TASK-094i.
 */
export async function myOrganizerVerifications(): Promise<readonly OrganizerVerification[]> {
  return api({ path: '/me/verification/organizer' }, OrganizerVerificationListSchema);
}

/**
 * `POST /me/verification/organizer`: the documents are `verification` media
 * this account already uploaded (`media.ts`), named by id. A pending request
 * refuses a second (409 `already_pending`).
 */
export async function submitOrganizerVerification(
  input: OrganizerVerificationSubmit,
): Promise<OrganizerVerification> {
  const body = OrganizerVerificationSubmitSchema.parse(input);
  return api(
    { method: 'POST', path: '/me/verification/organizer', body },
    OrganizerVerificationSchema,
  );
}
