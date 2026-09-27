/**
 * One file through `POST /api/media` (P72: a verification selfie, a voice note).
 *
 * The multipart BFF route forwards the browser's bytes unchanged (`MED-1`: the
 * magic bytes decide what a file is). The CSRF header is set by hand rather
 * than through `mutationHeaders()`, whose JSON `Content-Type` would clobber the
 * multipart boundary — the reason `media-library.tsx` gives.
 *
 * The answer is read for its id, status and the envelope's message; nothing
 * else about it is trusted.
 */

import { z } from 'zod';

import { readCsrfCookie } from '@/lib/client/csrf-client';
import { CSRF_HEADER } from '@/lib/csrf-field';

const CreatedSchema = z.looseObject({ id: z.string().min(1), status: z.string() });
const EnvelopeSchema = z.looseObject({ message: z.string() });

export type UploadOutcome =
  | { readonly ok: true; readonly id: string; readonly status: string }
  | { readonly ok: false; readonly message: string | undefined };

export async function uploadMedia(input: {
  readonly file: Blob;
  readonly fileName: string;
  readonly ownerType: 'verification' | 'conversation' | 'service_project';
  readonly ownerId: string;
  readonly purpose?: 'voice';
}): Promise<UploadOutcome> {
  const form = new FormData();
  form.set('file', input.file, input.fileName);
  form.set('ownerType', input.ownerType);
  form.set('ownerId', input.ownerId);
  if (input.purpose !== undefined) form.set('purpose', input.purpose);

  try {
    const response = await fetch('/api/media', {
      method: 'POST',
      body: form,
      headers: { [CSRF_HEADER]: readCsrfCookie() },
    });
    const payload: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const envelope = EnvelopeSchema.safeParse(payload);
      return { ok: false, message: envelope.success ? envelope.data.message : undefined };
    }
    const created = CreatedSchema.safeParse(payload);
    return created.success
      ? { ok: true, id: created.data.id, status: created.data.status }
      : { ok: false, message: undefined };
  } catch {
    return { ok: false, message: undefined };
  }
}
