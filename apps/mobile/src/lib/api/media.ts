/**
 * `POST /media` and `GET /media/:id` — the phone's uploads (`MED-1`; P73).
 *
 * The one route that is not JSON: a multipart body built here and sent through
 * the client's `rawBody`, so `fetch` writes the boundary. The API reads the
 * **bytes** for the kind (magic numbers, never the name or the MIME type the
 * phone supplies).
 *
 * ## The file part is an `expo-file-system` `File`, not `{ uri, name, type }`
 *
 * Expo SDK 57 installs its own WinterCG `fetch` as the global one
 * (`expo/src/winter/runtime.native.ts`), and its multipart encoder
 * (`fetch/convertFormData.ts`) takes a `Blob` or anything with `bytes()` —
 * "`uri` is not supported for React Native's FormData". React Native's old
 * `{ uri, name, type }` part therefore failed **before any request left the
 * phone** (`Unsupported FormDataPart implementation`, reported as "Could not
 * reach JEIGER"), so every phone upload — the selfie, the voice note — had
 * never worked on a device; unit tests on Node's `FormData` could not see it.
 * Found by TASK-094f's first Detox run of a photo upload. A `File` for the URI
 * implements `Blob` and streams its bytes, and its name and type come from the
 * file itself. Two owner types matter to dating: `verification` (the
 * selfie; the owner is the person themselves) and `conversation` (a voice
 * note, with `purpose: 'voice'` picking the audio allow-list). The API's owner
 * registry decides whether the caller may upload there.
 */

import { File } from 'expo-file-system';
import { MediaViewSchema, type MediaView } from '@jeiger/contracts';
import { z } from 'zod';

import { api } from './client';

/** A transfer is slower than a read, and a timeout mid-upload loses the file. */
const UPLOAD_TIMEOUT_MS = 60_000;

const CreatedSchema = z.looseObject({ id: z.string().min(1), status: z.string() });

export interface UploadInput {
  /** A `file://` URI the camera or recorder wrote. */
  readonly uri: string;
  /** `service_project`: a photo of the job, uploaded against the draft (TASK-094f). */
  readonly ownerType: 'verification' | 'conversation' | 'service_project';
  readonly ownerId: string;
  readonly purpose?: 'voice';
}

/**
 * The multipart body, with the file as an `expo-file-system` `File` — the part
 * Expo's `fetch` can encode (see above). `file` is injectable for the test,
 * which runs where the native module does not.
 */
export function uploadForm(
  input: UploadInput,
  // `File` implements `Blob` at runtime; this TypeScript's DOM `Blob` declares a
  // member (`textStream`) expo-file-system's types do not, hence the cast.
  file: (uri: string) => Blob = (uri) => new File(uri) as unknown as Blob,
): FormData {
  const form = new FormData();
  form.append('ownerType', input.ownerType);
  form.append('ownerId', input.ownerId);
  if (input.purpose !== undefined) form.append('purpose', input.purpose);
  form.append('file', file(input.uri));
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
