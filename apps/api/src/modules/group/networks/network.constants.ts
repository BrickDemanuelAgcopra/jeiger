/**
 * Names the network half of `modules/group` writes (P100a · `NET-1`; ADR-135).
 */

/** `admin_audit.action` for every network write, organizer and administrator alike (the group arrangement). */
export const NETWORK_AUDIT_ACTIONS = {
  create: 'network.create',
  update: 'network.update',
  close: 'network.close',
  decide: 'network.decide',
  groupInvite: 'network.group.invite',
  groupMove: 'network.group.move',
} as const;

export const NETWORK_ENTITY_TYPES = {
  network: 'network',
  membership: 'network_group',
} as const;

/** The role a network is administered through — catalogued since P13. */
export const NETWORK_ADMIN_ROLE = 'network.admin';

/** The permission that runs a network, and the one only a group's Primary Organizer holds. */
export const NETWORK_MANAGE = 'permission.network.manage';
export const GROUP_OWNER_PERMISSION = 'permission.group.transfer';
