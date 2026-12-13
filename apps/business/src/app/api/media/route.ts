/**
 * `POST /api/media` — upload one photo (`MED-1`, `REV-1`'s review media,
 * `BIZ-2`'s claim evidence).
 *
 * ## Why this is a route handler and not a Server Action
 *
 * A Server Action *can* take a `File`, but the file then travels inside React's
 * action payload, is buffered by the framework, and arrives having been
 * re-encoded. `MED-1`'s whole first line is that **the file's magic bytes
 * decide what it is** — so the bytes that reach `apps/api` must be the bytes the
 * browser picked, unchanged. A multipart POST forwarded verbatim is the only
 * shape that guarantees that.
 *
 * ## What this handler validates, and what it deliberately does not
 *
 * It checks CSRF, checks there is a session, and checks that the owner fields
 * are present and of a type the consumer surfaces are allowed to attach to.
 * It does **not** look at the file: not the extension, not the declared content
 * type, not the size. Every one of those is a lie a client can tell, and
 * `apps/api` already answers them from the bytes — magic-byte sniffing, a pixel
 * ceiling against image bombs, EXIF stripping, a re-encode. A size check here
 * would duplicate `upload.max_image_bytes`, a config row this app cannot read,
 * and would eventually disagree with it.
 *
 * The one thing it *does* bound is the owner type, and that is authorisation
 * rather than validation: `MediaOwnerRegistry` denies an upload against an
 * entity the caller may not manage, and narrowing the list here means a bug in
 * this app cannot be used to probe which entity types exist.
 */

import { NextResponse } from 'next/server';
import type { MediaOwnerType } from '@jeiger/contracts';

import { ApiError, rawApiFetch } from '@/lib/server/api-client';
import { errorResponse, forwardedFrom, guarded } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

/**
 * The owner types a consumer surface uploads against.
 *
 * `review` is `REV-1`'s photos, `business` is `BIZ-2`'s claim evidence, and
 * `profile` is P30's avatar. Anything else — a product photo, a group cover —
 * belongs to `apps/business` or `apps/admin` and has no form here.
 */
/**
 * What this surface may attach a file to.
 *
 * A closed set rather than "whatever the form said". `business` is the gallery
 * and a verification document, `product` is a catalogue photo, `message` is an
 * inbox attachment, and `group` is §25 row 4's logo — this console runs
 * organizers as well as businesses, and `GroupMediaOwnerContributor.canManage`
 * asks `permission.group.edit` at the group's own scope, which is the same
 * permission the Branding screen is drawn on. `profile` and `review` are the
 * consumer app's and are not here — a dashboard has no business uploading to
 * somebody's profile, and a business replying to a review is replying rather
 * than reviewing. `network` is a Pro Network's logo and header (P100f): its
 * `NetworkMediaOwnerContributor.canManage` asks `permission.network.manage` at
 * the network, the key the network console's Profile page is drawn on.
 */
const ALLOWED_OWNER_TYPES: ReadonlySet<MediaOwnerType> = new Set<MediaOwnerType>([
  'business',
  'product',
  'conversation',
  'group',
  'network',
  // TASK-282: the venue's QR code for payment by QR (its editors attach).
  'venue_payment',
  // TASK-295: a permit's proof files, private to the business and the reviewers.
  'permit',
]);

/** An upload is slower than a read and a timeout mid-transfer loses the file. */
const UPLOAD_TIMEOUT_MS = 60_000;

export async function POST(request: Request): Promise<NextResponse> {
  return guarded(request, async () => {
    const token = await accessToken();
    if (token === undefined) {
      return NextResponse.json(
        { code: 'unauthenticated', message: 'Please sign in to upload.', fieldErrors: [] },
        { status: 401, headers: { 'Cache-Control': 'no-store' } },
      );
    }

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

    if (typeof ownerType !== 'string' || !ALLOWED_OWNER_TYPES.has(ownerType as MediaOwnerType)) {
      return NextResponse.json(
        {
          code: 'validation_failed',
          message: 'That attachment target is not supported here.',
          fieldErrors: [{ path: 'ownerType', code: 'unsupported', message: 'Unsupported.' }],
        },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    if (typeof ownerId !== 'string' || ownerId.length === 0 || !(file instanceof File)) {
      return NextResponse.json(
        {
          code: 'validation_failed',
          message: 'A file and the thing it belongs to are both required.',
          fieldErrors: [],
        },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    /*
     * Rebuilt rather than forwarded whole. The browser's form may carry
     * anything — a stray field, a second file — and `ValidationPipe` runs with
     * `forbidNonWhitelisted`, so an extra field would turn every upload into a
     * 400 that looks like a rejected file. Copying the four fields the API
     * declares is what keeps the failure mode "this file was refused" rather
     * than "uploads stopped working".
     */
    const outgoing = new FormData();
    outgoing.set('file', file, file.name);
    outgoing.set('ownerType', ownerType);
    outgoing.set('ownerId', ownerId);

    const caption = incoming.get('caption');
    if (typeof caption === 'string' && caption.length > 0) outgoing.set('caption', caption);

    const response = await rawApiFetch({
      method: 'POST',
      path: '/media',
      rawBody: outgoing,
      accessToken: token,
      forward: forwardedFrom(request),
      timeoutMs: UPLOAD_TIMEOUT_MS,
    });

    const body = await response.text();

    return new NextResponse(body, {
      status: response.status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store, private' },
    });
  });
}
