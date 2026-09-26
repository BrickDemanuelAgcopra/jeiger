/**
 * `POST /api/media` — upload one picture for a CMS document (P90c · `CMS-1`).
 *
 * The CMS is the one place this console publishes media: a page's image block,
 * a band's picture, a social card. The owner is the **document** — a draft is
 * created first and pictures are uploaded against it (`CmsMediaOwnerContributor`,
 * which asks `permission.cms.manage` and that the document exists).
 *
 * ## A route handler, not a Server Action
 *
 * `MED-1` decides what a file is from its **magic bytes**, in the API, so the
 * bytes that reach it must be the bytes the browser picked. A multipart POST
 * forwarded verbatim guarantees that; a Server Action would carry the file
 * through React's payload. Nothing here looks at the file — not its extension,
 * its declared type or its size, each a claim a client can make up and each
 * answered from the bytes by the API (magic-byte sniffing, a pixel ceiling,
 * EXIF stripping, a re-encode).
 *
 * ## What it does bound
 *
 * CSRF (`guarded`: same origin, and the double-submit header), a session, and
 * the owner type — **`cms` only**. That is authorisation rather than
 * validation: this console has no other surface that uploads, so a bug here
 * cannot be used to attach a file to a business or a profile.
 */

import { NextResponse } from 'next/server';
import { z } from 'zod';

import { ApiError, rawApiFetch } from '@/lib/server/api-client';
import { errorResponse, forwardedFrom, guarded } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

/** The one owner type this console uploads against. */
const CMS_MEDIA_OWNER_TYPE = 'cms';

/** An upload is slower than a read, and a timeout mid-transfer loses the file. */
const UPLOAD_TIMEOUT_MS = 60_000;

function refused(status: number, code: 'validation_failed' | 'unauthenticated', message: string) {
  return NextResponse.json(
    { code, message, fieldErrors: [] },
    { status, headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function POST(request: Request): Promise<NextResponse> {
  return guarded(request, async () => {
    const token = await accessToken();
    if (token === undefined) return refused(401, 'unauthenticated', 'Sign in again to upload.');

    let incoming: FormData;
    try {
      incoming = await request.formData();
    } catch {
      return errorResponse(
        new ApiError(400, {
          code: 'validation_failed',
          message: 'That upload could not be read.',
          fieldErrors: [],
        }),
      );
    }

    const ownerType = incoming.get('ownerType');
    const ownerId = incoming.get('ownerId');
    const file = incoming.get('file');
    if (ownerType !== CMS_MEDIA_OWNER_TYPE) {
      return refused(
        400,
        'validation_failed',
        'This console uploads pictures for CMS documents only.',
      );
    }
    if (
      typeof ownerId !== 'string' ||
      !z.uuid().safeParse(ownerId).success ||
      !(file instanceof File)
    ) {
      return refused(
        400,
        'validation_failed',
        'A file and the document it belongs to are both required.',
      );
    }

    /*
     * Rebuilt rather than forwarded whole: `ValidationPipe` runs with
     * `forbidNonWhitelisted`, so a stray field from the browser would turn the
     * upload into a 400 that reads like a rejected file.
     */
    const outgoing = new FormData();
    outgoing.set('file', file, file.name);
    outgoing.set('ownerType', ownerType);
    outgoing.set('ownerId', ownerId);

    const response = await rawApiFetch({
      method: 'POST',
      path: '/media',
      rawBody: outgoing,
      accessToken: token,
      forward: forwardedFrom(request),
      timeoutMs: UPLOAD_TIMEOUT_MS,
    });

    return new NextResponse(await response.text(), {
      status: response.status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store, private' },
    });
  });
}
