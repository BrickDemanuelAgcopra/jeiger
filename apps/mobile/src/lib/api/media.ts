/**
 * `POST /media` and `GET /media/:id` — the phone's uploads (`MED-1`; P73).
 *
 * The one route that is not JSON: a multipart body built here and sent through
 * the client's `rawBody`, so `fetch` writes the boundary. The API reads the
 * **bytes** for the kind (magic numbers, never the name or the MIME type the
 * phone supplies), so the name and type below are hints for the multipart part
 * and nothing more. Two owner types matter to dating: `verification` (the
 * selfie; the owner is the person themselves) and `conversation` (a voice
 * note, with `purpose: 'voice'` picking the audio allow-list). The API's owner
 * registry decides whether the caller may upload there.
 */

import { MediaViewSchema, type MediaView } from '@jeiger/contracts';
import { z } from 'zod';

import { api } from './client';

/** A transfer is slower than a read, and a timeout mid-upload loses the file. */
const UPLOAD_TIMEOUT_MS = 60_000;

const CreatedSchema = z.looseObject({ id: z.string().min(1), status: z.string() });

export interface UploadInput {
  /** A `file://` URI the camera or recorder wrote. */
  readonly uri: string;
  readonly name: string;
  readonly type: string;
  readonly ownerType: 'verification' | 'conversation';
  readonly ownerId: string;
  readonly purpose?: 'voice';
}

/**
 * The multipart body. React Native's `FormData` takes a `{ uri, name, type }`
 * object as a file part and streams the file from disk — the one place its
 * `FormData` differs from the DOM's, which is why the value is cast.
 */
export function uploadForm(input: UploadInput): FormData {
  const form = new FormData();
  form.append('ownerType', input.ownerType);
  form.append('ownerId', input.ownerId);
  if (input.purpose !== undefined) form.append('purpose', input.purpose);
  form.append('file', { uri: input.uri, name: input.name, type: input.type } as unknown as Blob);
  return form;
}

export async function uploadMedia(input: UploadInput): Promise<{ id: string; status: string }> {
  const created = await api(
    { method: 'POST', path: '/media', rawBody: uploadForm(input), timeoutMs: UPLOAD_TIMEOUT_MS },
    CreatedSchema,
  );
  return { id: created.id, status: created.status };
}

/** One item with a URL per variant — signed and short-lived for a private owner type. */
export async function mediaItem(mediaId: string): Promise<MediaView> {
  return api({ path: `/media/${encodeURIComponent(mediaId)}` }, MediaViewSchema);
}
