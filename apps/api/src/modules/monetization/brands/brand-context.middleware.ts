/**
 * Which white-label brand a request is for (TASK-107a · `MON-4`; ADR-011 §2).
 *
 * Registered on every route but the probes, like `GeoContextMiddleware`. While
 * `white_label` is off it does nothing at all: `request.brand` stays
 * `undefined` — "nothing was resolved", which binds no session (TASK-107b) —
 * and every request is the core storefront. While it is on:
 *
 * 1. the request's hostname (`request.hostname`, which honours
 *    `X-Forwarded-Host` from the one proxy `trust proxy` admits) is looked up
 *    among the **verified** domains of **active** brands;
 * 2. `x-jeiger-brand` is read — the header a brand's own app and its
 *    server-side renderer name their brand in, since they reach the API under
 *    the API's hostname rather than the brand's;
 * 3. `resolveRequestBrand` decides: a brand host wins, a header naming another
 *    brand there is `400 brand_mismatch`, a header naming no active brand is
 *    `400 unknown_brand`, and neither is the core;
 * 4. `request.brand` is written (`null` for the core) and **the rest of the
 *    request runs inside `runInBrand`** with the brand's id and operator, so
 *    every `ConfigStore` read and flag it makes resolves for that brand, and
 *    every fee it resolves and movement it records is that brand's, without
 *    being told.
 *
 * The brand is a **storefront**, not a credential (ADR-011 §2, PRD §12 q1171):
 * naming one shows that storefront's settings and features, which anybody can
 * see by visiting it. What stops it changing a signed-in person's prices is
 * the session binding (TASK-107b, ADR-170 §2): `JwtAuthGuard` and the session
 * service compare `request.brand` with the account's home brand.
 *
 * A directory that cannot be read is `503 brand_unavailable`: answering as the
 * core would show a brand's customers the core's prices and features.
 */

import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
  type NestMiddleware,
} from '@nestjs/common';
import { BRAND_HEADER, resolveRequestBrand } from '@jeiger/contracts';

import { runInBrand } from '../../../common/brand-scope.js';
import { FlagsService } from '../../flags/flags.service.js';
import { BrandDirectory, type DirectoryBrand } from './brand-directory.service.js';

/** The slice of the request this reads and writes. Structural, like `GeoAwareRequest`. */
export interface BrandAwareRequest {
  hostname?: string;
  headers?: Record<string, string | string[] | undefined>;
  brand?: DirectoryBrand | null;
}

function headerValue(value: string | string[] | undefined): string | null {
  if (value === undefined) return null;
  // Repeated headers are joined by Node; a list is a client that cannot decide.
  return Array.isArray(value) ? value.join(',') : value;
}

@Injectable()
export class BrandContextMiddleware implements NestMiddleware {
  constructor(
    private readonly flags: FlagsService,
    private readonly directory: BrandDirectory,
  ) {}

  async use(request: BrandAwareRequest, _response: unknown, next: () => void): Promise<void> {
    if (!(await this.flags.isOn('white_label'))) {
      next();
      return;
    }

    let snapshot;
    try {
      snapshot = await this.directory.snapshot();
    } catch {
      throw new ServiceUnavailableException({
        message: 'Which storefront this request is for cannot be told right now.',
        reason: 'brand_unavailable',
      });
    }

    const hostBrand = snapshot.brandOfHost(request.hostname?.toLowerCase());
    const header = headerValue(request.headers?.[BRAND_HEADER]);
    const verdict = resolveRequestBrand({
      hostBrand: hostBrand?.slug ?? null,
      header,
      headerBrand: header !== null && snapshot.brand(header.trim()) !== null,
    });

    if (verdict.kind === 'refused') {
      throw new BadRequestException({
        message:
          verdict.reason === 'brand_mismatch'
            ? 'This request names a different brand from the one its address belongs to.'
            : 'This request names no brand that is open.',
        reason: verdict.reason,
      });
    }

    const brand = verdict.kind === 'brand' ? snapshot.brand(verdict.slug) : null;
    request.brand = brand;
    runInBrand(brand, next);
  }
}
