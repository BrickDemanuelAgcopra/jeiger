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
  PersonVerificationAttemptSchema,
  StartIdVerificationSchema,
  StartPhotoVerificationSchema,
  type IdDocumentType,
  type IdVerificationSession,
  type MyVerification,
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
