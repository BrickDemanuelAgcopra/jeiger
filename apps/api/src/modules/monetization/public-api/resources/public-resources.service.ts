/**
 * The four public resources, masked to the caller's tier (P91 · `MON-3`
 * "field exposure per tier"; feature map §39 "fields per tier").
 *
 * Each read goes to the module that owns the rows through its narrow port —
 * `BUSINESS_PUBLIC_API` (places, products), `PUBLIC_EVENTS`, `BUSINESS_LEADS` —
 * which decides what is public and answers the whole public record. This
 * service decides only **which fields of it the tier sees**:
 * `effectivePublicFields(tier, resource, ceiling)` then `maskPublicRecord`, the
 * same two functions the tier's OpenAPI document is generated from, so the
 * document and the response cannot disagree.
 *
 * The Places ceiling is `business.api_fields` (P26: "which listing fields the
 * public Places-style API exposes", shipped empty). A tier can sell no listing
 * field the platform has not opted in. The other three resources have no
 * platform ceiling — their records were cut to what may leave by their owners.
 *
 * Leads are **the calling application's own business's**, always: the business
 * id comes from the credential, never from the request. A network's application
 * has no business and reads no leads (P100h, q922): the gateway already narrows
 * its scopes, and this service refuses again rather than ask the port for a
 * business that is not there.
 *
 * Cursors are opaque: `base64url(JSON {r: resource, a: lastId})`, refused when
 * they were not issued for this resource.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  effectivePublicFields,
  maskPublicRecord,
  type PublicApiRecordOf,
  type PublicApiResource,
} from '@jeiger/contracts';
import { z } from 'zod';

import {
  BUSINESS_PUBLIC_API,
  type BusinessPublicApiPort,
} from '../../../business/public-api/business-public-api.port.js';
import { ConfigStore } from '../../../config/config-store.service.js';
import {
  PUBLIC_EVENTS,
  type PublicEventsPort,
} from '../../../event/public-api/public-events.port.js';
import {
  BUSINESS_LEADS,
  type BusinessLeadsPort,
} from '../../../services/public-api/business-leads.port.js';
import { DEFAULT_PUBLIC_PAGE_SIZE } from '../public-api.constants.js';
import { PublicApiRejectedError } from '../public-api.errors.js';
import type { ApiCaller } from '../public-api.types.js';

export interface PublicListQuery {
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
  readonly categoryId?: string | undefined;
  readonly locationId?: string | undefined;
  readonly businessId?: string | undefined;
}

export interface PublicListPage<R extends PublicApiResource> {
  readonly items: PublicApiRecordOf[R][];
  readonly nextCursor: string | null;
}

const CursorSchema = z.object({ r: z.string(), a: z.uuid() }).strict();

@Injectable()
export class PublicResourcesService {
  constructor(
    @Inject(BUSINESS_PUBLIC_API) private readonly business: BusinessPublicApiPort,
    @Inject(PUBLIC_EVENTS) private readonly events: PublicEventsPort,
    @Inject(BUSINESS_LEADS) private readonly leads: BusinessLeadsPort,
    private readonly config: ConfigStore,
  ) {}

  async list<R extends PublicApiResource>(
    caller: ApiCaller,
    resource: R,
    query: PublicListQuery,
  ): Promise<PublicListPage<R>> {
    const after = query.cursor === undefined ? null : decodeCursor(query.cursor, resource);
    const max = await this.config.get('public_api.page_size_max');
    const limit = Math.min(Math.max(1, query.limit ?? DEFAULT_PUBLIC_PAGE_SIZE), max);
    const page = await this.read(caller, resource, after, limit, query);
    const fields = await this.fieldsFor(caller, resource);
    return {
      items: page.items.map((record) => maskPublicRecord(resource, record, fields)),
      nextCursor: page.nextAfter === null ? null : encodeCursor(resource, page.nextAfter),
    };
  }

  async get<R extends PublicApiResource>(
    caller: ApiCaller,
    resource: R,
    id: string,
  ): Promise<PublicApiRecordOf[R]> {
    const record = (await this.readOne(caller, resource, id)) as PublicApiRecordOf[R] | null;
    if (record === null) {
      throw new PublicApiRejectedError('not_found', 'There is no such record.');
    }
    return maskPublicRecord(resource, record, await this.fieldsFor(caller, resource));
  }

  /** The fields this caller's tier is served for a resource, after the platform ceiling. */
  async fieldsFor(caller: ApiCaller, resource: PublicApiResource): Promise<readonly string[]> {
    return effectivePublicFields(caller.plan, resource, await this.ceilingFor(resource));
  }

  async ceilingFor(resource: PublicApiResource): Promise<readonly string[] | undefined> {
    return resource === 'places' ? this.config.get('business.api_fields') : undefined;
  }

  private async read<R extends PublicApiResource>(
    caller: ApiCaller,
    resource: R,
    after: string | null,
    limit: number,
    query: PublicListQuery,
  ): Promise<{ items: readonly PublicApiRecordOf[R][]; nextAfter: string | null }> {
    const filters = {
      ...(query.categoryId === undefined ? {} : { categoryId: query.categoryId }),
      ...(query.locationId === undefined ? {} : { locationId: query.locationId }),
    };
    switch (resource) {
      case 'places': {
        return (await this.business.places({ after, limit, ...filters })) as never;
      }
      case 'products': {
        return (await this.business.products({
          after,
          limit,
          ...(query.categoryId === undefined ? {} : { categoryId: query.categoryId }),
          ...(query.businessId === undefined ? {} : { businessId: query.businessId }),
        })) as never;
      }
      case 'events': {
        return (await this.events.list({ after, limit, ...filters })) as never;
      }
      case 'leads': {
        return (await this.leads.list(leadsOwner(caller), { after, limit })) as never;
      }
      default: {
        throw new PublicApiRejectedError('not_found', 'There is no such resource.');
      }
    }
  }

  private async readOne(
    caller: ApiCaller,
    resource: PublicApiResource,
    id: string,
  ): Promise<PublicApiRecordOf[PublicApiResource] | null> {
    switch (resource) {
      case 'places': {
        return this.business.place(id);
      }
      case 'products': {
        return this.business.product(id);
      }
      case 'events': {
        return this.events.get(id);
      }
      case 'leads': {
        return this.leads.get(leadsOwner(caller), id);
      }
    }
  }
}

/** The business whose leads a caller reads — its own, and only a business has any. */
function leadsOwner(caller: ApiCaller): string {
  const businessId = caller.application.businessId;
  if (businessId === null) {
    throw new PublicApiRejectedError('scope', 'This credential does not hold leads:read.', {
      scope: 'leads:read',
    });
  }
  return businessId;
}

export function encodeCursor(resource: PublicApiResource, after: string): string {
  return Buffer.from(JSON.stringify({ r: resource, a: after })).toString('base64url');
}

export function decodeCursor(cursor: string, resource: PublicApiResource): string {
  try {
    const parsed = CursorSchema.safeParse(
      JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')),
    );
    if (parsed.success && parsed.data.r === resource) return parsed.data.a;
  } catch {
    // Falls through to the refusal.
  }
  throw new PublicApiRejectedError('bad_cursor', 'That cursor was not issued for this list.');
}
