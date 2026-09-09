/**
 * The HTTP surface: what each refusal turns into, and what the DTOs accept.
 *
 * The status codes are the point. A client branches on them, and three of the
 * mappings are easy to get wrong:
 *
 *  - **415, not 400**, for a file whose bytes are not a permitted media type.
 *    The request is well-formed; the *media type* is the problem, which is what
 *    415 means.
 *  - **422, not 415**, for an image bomb. We understood it and refuse to
 *    process it.
 *  - **404, not 403**, for a gallery the viewer may not see. Telling an
 *    outsider that a private group exists is itself a disclosure.
 */

import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  PayloadTooLargeException,
  UnprocessableEntityException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { GalleryNotVisibleError } from '../../../src/modules/content/media/gallery.service.js';
import { ImageDecodeError } from '../../../src/modules/content/media/image-pipeline.js';
import { UploadRejectedError } from '../../../src/modules/content/media/media-file.js';
import { toHttp } from '../../../src/modules/content/media/media.controller.js';
import {
  MediaForbiddenError,
  MediaLimitReachedError,
  MediaReorderMismatchError,
} from '../../../src/modules/content/media/media.service.js';
import { MediaNotFoundError } from '../../../src/modules/content/media/media.store.js';
import {
  GalleryQueryDto,
  MediaReorderDto,
  MediaReportDto,
  MediaUploadDto,
} from '../../../src/modules/content/media/dto/media.dto.js';

const OWNER = '11111111-2222-4333-8444-555555555555';

describe('the error map', () => {
  it('answers 415 for bytes that are not a permitted media type', () => {
    expect(toHttp(new UploadRejectedError({ reason: 'unidentifiable' }))).toBeInstanceOf(
      UnsupportedMediaTypeException,
    );
    expect(
      toHttp(new UploadRejectedError({ reason: 'type_not_allowed', mime: 'application/pdf' })),
    ).toBeInstanceOf(UnsupportedMediaTypeException);
  });

  it('answers 413 for a file over the configured size limit', () => {
    expect(
      toHttp(new UploadRejectedError({ reason: 'too_large', bytes: 20, limit: 10 })),
    ).toBeInstanceOf(PayloadTooLargeException);
  });

  it('separates the image bomb (422) from the undecodable file (415)', () => {
    expect(toHttp(new ImageDecodeError('exceeds pixel limit', 'too_many_pixels'))).toBeInstanceOf(
      UnprocessableEntityException,
    );
    expect(toHttp(new ImageDecodeError('corrupt header', 'undecodable'))).toBeInstanceOf(
      UnsupportedMediaTypeException,
    );
  });

  it('answers 422 when the entity is already at its media limit', () => {
    expect(toHttp(new MediaLimitReachedError('image', 20))).toBeInstanceOf(
      UnprocessableEntityException,
    );
  });

  it('answers 403 for an entity the caller may not manage', () => {
    expect(toHttp(new MediaForbiddenError('business'))).toBeInstanceOf(ForbiddenException);
  });

  it('answers 404 — not 403 — for a gallery the viewer may not see', () => {
    expect(toHttp(new GalleryNotVisibleError('group'))).toBeInstanceOf(NotFoundException);
    expect(toHttp(new MediaNotFoundError('x'))).toBeInstanceOf(NotFoundException);
  });

  it('answers 400 for a reorder that does not match the gallery', () => {
    expect(toHttp(new MediaReorderMismatchError(3, 1))).toBeInstanceOf(BadRequestException);
  });

  it('passes anything it does not recognise through unchanged', () => {
    const unknown = new Error('a Redis timeout');
    expect(toHttp(unknown)).toBe(unknown);
  });
});

/** Runs a DTO through the pipe's transform + validate, as Nest would. */
function validate<T extends object>(dto: new () => T, payload: unknown): string[] {
  return validateSync(plainToInstance(dto, payload), {
    whitelist: true,
    forbidNonWhitelisted: true,
  }).flatMap((error) =>
    Object.keys(error.constraints ?? {}).map((rule) => `${error.property}:${rule}`),
  );
}

describe('the upload DTO', () => {
  it('accepts the owner, an optional caption, label and before/after role', () => {
    expect(
      validate(MediaUploadDto, {
        ownerType: 'business',
        ownerId: OWNER,
        caption: 'The terrace at dusk',
        label: 'interior',
        beforeAfter: 'before',
      }),
    ).toEqual([]);
  });

  it('rejects a field asserting what the file is', () => {
    // `kind`, `mimeType`, `width` — every one is a fact about the bytes, and
    // every fact about the bytes is read from the bytes. `forbidNonWhitelisted`
    // is what makes an attempt to send one a 400 rather than a silent no-op.
    expect(
      validate(MediaUploadDto, { ownerType: 'profile', ownerId: OWNER, kind: 'image' }),
    ).toEqual(['kind:whitelistValidation']);
  });

  it('rejects an owner type outside the closed set', () => {
    expect(validate(MediaUploadDto, { ownerType: 'invoice', ownerId: OWNER })).toContain(
      'ownerType:isIn',
    );
  });

  it('rejects a label that is not a key', () => {
    expect(
      validate(MediaUploadDto, { ownerType: 'profile', ownerId: OWNER, label: 'Not A Key' }),
    ).toContain('label:matches');
  });
});

describe('the reorder DTO', () => {
  it('accepts a list of ids', () => {
    expect(validate(MediaReorderDto, { mediaIds: [OWNER] })).toEqual([]);
  });

  it('rejects an empty list', () => {
    expect(validate(MediaReorderDto, { mediaIds: [] })).toContain('mediaIds:arrayMinSize');
  });

  it('rejects something that is not an id', () => {
    expect(validate(MediaReorderDto, { mediaIds: ['first'] })).toContain('mediaIds:isUuid');
  });
});

describe('the report DTO', () => {
  it('accepts a catalogue-shaped reason key', () => {
    expect(validate(MediaReportDto, { reason: 'nudity', detail: 'Explicit.' })).toEqual([]);
  });

  it('rejects a reason that is prose rather than a key', () => {
    // The vocabulary is the `report_reasons` catalogue and is P25's; the shape
    // is checked here so a free-text reason cannot become one by accident.
    expect(validate(MediaReportDto, { reason: 'It is very bad!' })).toContain('reason:matches');
  });
});

describe('the gallery query', () => {
  it('coerces a limit that arrived as a query string', () => {
    const parsed = plainToInstance(GalleryQueryDto, { order: 'popular', limit: '25' });
    expect(parsed.limit).toBe(25);
    expect(validate(GalleryQueryDto, { order: 'popular', limit: '25' })).toEqual([]);
  });

  it('rejects a limit past the page ceiling', () => {
    expect(validate(GalleryQueryDto, { limit: '5000' })).toContain('limit:max');
  });

  it('rejects an order it does not know', () => {
    expect(validate(GalleryQueryDto, { order: 'best' })).toContain('order:isIn');
  });
});
