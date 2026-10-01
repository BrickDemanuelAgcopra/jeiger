/**
 * P100h · an application's owner, between the two id columns every
 * owner-keyed row carries and the `ApiOwner` the services take (PRD §12 q922;
 * ADR-138). The migration's CHECK guarantees exactly one id is set; these are
 * the only functions that read the pair.
 */

import type { ApiOwnerType } from '@jeiger/contracts';

import type { ApiOwner, ApiOwnerIds } from './public-api.types.js';

export const businessOwner = (id: string): ApiOwner => ({ type: 'business', id });
export const networkOwner = (id: string): ApiOwner => ({ type: 'network', id });

/** The row's owner. A row naming neither is a broken invariant, not a refusal. */
export function ownerOf(row: ApiOwnerIds): ApiOwner {
  if (row.businessId !== null) return businessOwner(row.businessId);
  if (row.networkId !== null) return networkOwner(row.networkId);
  throw new Error('an API row names no owner');
}

/** The pair of columns an owner is written to, and matched on (`business_id = $1 OR network_id = $2`). */
export function ownerIds(owner: ApiOwner): ApiOwnerIds {
  return owner.type === 'business'
    ? { businessId: owner.id, networkId: null }
    : { businessId: null, networkId: owner.id };
}

export function ownsRow(owner: ApiOwner, row: ApiOwnerIds): boolean {
  const ids = ownerIds(owner);
  return row.businessId === ids.businessId && row.networkId === ids.networkId;
}

/** A key naming the owner in a lock or a cache — a business and a network never share one. */
export function ownerKey(owner: ApiOwner): string {
  return `${owner.type}:${owner.id}`;
}

/** The wire triple (`ownerType`, `businessId`, `networkId`) every owner-keyed contract carries. */
export function wireOwner(row: ApiOwnerIds): {
  ownerType: ApiOwnerType;
  businessId: string | null;
  networkId: string | null;
} {
  return { ownerType: ownerOf(row).type, businessId: row.businessId, networkId: row.networkId };
}
