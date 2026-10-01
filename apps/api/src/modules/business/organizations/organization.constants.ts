/**
 * Names the enterprise organization half of `modules/business` writes (P101a ·
 * `ADS-3`; ADR-141).
 */

/** `admin_audit.action` for every organization write, an owner's or an administrator's. */
export const ORGANIZATION_AUDIT_ACTIONS = {
  create: 'organization.create',
  update: 'organization.update',
  close: 'organization.close',
  decide: 'organization.decide',
  locationAdd: 'organization.location.add',
  locationUpdate: 'organization.location.update',
  locationEnd: 'organization.location.end',
  groupWrite: 'organization.location_group.write',
  groupDelete: 'organization.location_group.delete',
  importCreate: 'organization.import.create',
  importApply: 'organization.import.apply',
  importDiscard: 'organization.import.discard',
  // P101b · ADR-142.
  routingSave: 'organization.lead_routing.save',
} as const;

export const ORGANIZATION_ENTITY_TYPES = {
  organization: 'business_organization',
  location: 'organization_location',
  group: 'organization_location_group',
  import: 'organization_import',
} as const;

/** The founder's grant at the organization — §38's top rung, reaching every location. */
export const ORGANIZATION_OWNER_ROLE = 'business.owner';

/**
 * The verbs asked at the organization. `team.manage` runs its structure (who,
 * which locations, which groups, closing it); `business.edit` its profile and
 * its bulk updates — the same two a single listing's team is split by.
 */
export const ORGANIZATION_TEAM = 'permission.team.manage';
export const ORGANIZATION_EDIT = 'permission.business.edit';

/** How many imports `GET …/imports` lists, newest first. */
export const ORGANIZATION_IMPORTS_LISTED = 50;
