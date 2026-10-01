/**
 * Pro Networks — `NET-1` (P100a · TASK-100a; feature map §27 row 2; ADR-135).
 *
 * > `| Pro Network: create, profile, logo, header, description, links,
 * > unlimited groups, network admins, local organizers, sponsors,
 * > network/cross-group events, cross-group messaging, member
 * > analytics/exports, API | — | Network dashboard | Approve/manage,
 * > entitlement, limits, privacy controls, keys | M |`
 *
 * What this file carries, and where the rest of the row went:
 *
 * | §27 says                    | here |
 * |-----------------------------|------|
 * | create                      | `POST /networks`, `@Requires('network.create')` (flag `pro_networks`, seeded off) |
 * | profile, logo, header, description, links | {@link NetworkSchema}; logo and header are the network's own photos |
 * | unlimited groups            | a network holds any number of groups; a group is in **one** network (q906) |
 * | network admins              | the catalogued `network.admin` role, granted at the network; it reaches the network's groups (ADR-135) |
 * | local organizers            | derived: the organizer grants at each member group (q908), {@link NetworkLocalOrganizerSchema} |
 * | Approve/manage              | a network is created `pending` and an administrator decides ({@link NETWORK_DECISIONS}) |
 * | limits                      | `network.admins_max` |
 * | sponsors                    | P100b: `/networks/:networkId/sponsors` (`@Requires('sponsors')`); the approved ones ride {@link NetworkSchema} while the founder's plan holds `sponsors` |
 * | network/cross-group events  | P100b: an event of kind `network` naming the network and two or more of its groups (`NETWORK_EVENT_GROUPS_MIN`, `networkEventAudience`, ADR-136) |
 * | cross-group messaging       | P100b: the `network` broadcast subject — each active member of its groups once |
 * | member analytics/exports, API keys | TASK-100c |
 *
 * **Joining is consented to by both owners** (q907): the network invites, and
 * the group's Primary Organizer (`permission.group.transfer` at the group, the
 * one verb only they hold) accepts. Joining hands the network's admins every
 * organizer verb their role carries at the group, so nobody else may say yes
 * on the group's behalf.
 */

import { z } from 'zod';

import { PublicSponsorSchema } from './business-page.js';
import { GroupSocialLinkSchema, GroupStatusSchema, GroupVisibilitySchema } from './group.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/* ------------------------------------------------------------ the network */

/**
 * - `pending` — founded, waiting for an administrator (§27 "Approve/manage");
 *   its admins may shape the profile and invite groups, and nothing else sees it.
 * - `approved` — live: public page, and its admins reach its groups.
 * - `rejected` — an administrator said no. Terminal.
 * - `suspended` — an administrator stopped it; its admins reach nothing.
 * - `closed` — its admins ended it. Terminal; the slug stays taken.
 */
export const NETWORK_STATUSES = ['pending', 'approved', 'rejected', 'suspended', 'closed'] as const;
export const NetworkStatusSchema = z.enum(NETWORK_STATUSES);
export type NetworkStatus = z.infer<typeof NetworkStatusSchema>;

export const NETWORK_STATUS_TRANSITIONS: Readonly<Record<NetworkStatus, readonly NetworkStatus[]>> =
  {
    pending: ['approved', 'rejected', 'closed'],
    approved: ['suspended', 'closed'],
    suspended: ['approved', 'closed'],
    rejected: [],
    closed: [],
  };

export function canTransitionNetwork(from: NetworkStatus, to: NetworkStatus): boolean {
  return NETWORK_STATUS_TRANSITIONS[from].includes(to);
}

/** The only status in which a network's admins reach its groups (ADR-135 §2). */
export const REACHING_NETWORK_STATUSES: readonly NetworkStatus[] = ['approved'];

/** What an administrator may decide, and the status each one moves to. */
export const NETWORK_DECISIONS = ['approve', 'reject', 'suspend', 'reinstate'] as const;
export const NetworkDecisionSchema = z.enum(NETWORK_DECISIONS);
export type NetworkDecision = z.infer<typeof NetworkDecisionSchema>;

export const NETWORK_DECISION_TARGETS: Readonly<Record<NetworkDecision, NetworkStatus>> = {
  approve: 'approved',
  reject: 'rejected',
  suspend: 'suspended',
  reinstate: 'approved',
};

/** The statuses a decision may start from — `reinstate` only from `suspended`, `approve` only from `pending`. */
export const NETWORK_DECISION_SOURCES: Readonly<Record<NetworkDecision, readonly NetworkStatus[]>> =
  {
    approve: ['pending'],
    reject: ['pending'],
    suspend: ['approved'],
    reinstate: ['suspended'],
  };

/* ------------------------------------------------- a group in the network */

/**
 * - `invited` — the network asked; the group's Primary Organizer has not answered.
 * - `active` — the group is in the network.
 * - `declined` — the group said no.
 * - `removed` — the network withdrew an invitation or took the group out.
 * - `left` — the group took itself out.
 */
export const NETWORK_GROUP_STATUSES = ['invited', 'active', 'declined', 'removed', 'left'] as const;
export const NetworkGroupStatusSchema = z.enum(NETWORK_GROUP_STATUSES);
export type NetworkGroupStatus = z.infer<typeof NetworkGroupStatusSchema>;

export const NETWORK_GROUP_TRANSITIONS: Readonly<
  Record<NetworkGroupStatus, readonly NetworkGroupStatus[]>
> = {
  invited: ['active', 'declined', 'removed'],
  active: ['removed', 'left'],
  declined: [],
  removed: [],
  left: [],
};

export function canTransitionNetworkGroup(
  from: NetworkGroupStatus,
  to: NetworkGroupStatus,
): boolean {
  return NETWORK_GROUP_TRANSITIONS[from].includes(to);
}

/** The two statuses one network and one group may hold at once — the partial unique index. */
export const LIVE_NETWORK_GROUP_STATUSES: readonly NetworkGroupStatus[] = ['invited', 'active'];

/* ------------------------------------------------------------------ views */

/** One group on a network's page. Only an approved group is ever listed publicly. */
export const NetworkGroupSummarySchema = z
  .object({
    groupId: IdSchema,
    slug: z.string(),
    name: z.string(),
    visibility: GroupVisibilitySchema,
    joinedAt: IsoDateTimeSchema,
  })
  .strict();
export type NetworkGroupSummary = z.infer<typeof NetworkGroupSummarySchema>;

/** `GET /networks/:idOrSlug`. */
export const NetworkSchema = z
  .object({
    id: IdSchema,
    slug: z.string().min(1).max(200),
    name: z.string().min(1).max(500),
    description: z.string().nullable(),
    status: NetworkStatusSchema,
    websiteUrl: z.url().max(2_048).nullable(),
    socialLinks: z.array(GroupSocialLinkSchema),
    logoMediaId: IdSchema.nullable(),
    headerMediaId: IdSchema.nullable(),
    groups: z.array(NetworkGroupSummarySchema),
    /**
     * P100b: the approved sponsors, in the admins' order — empty unless the
     * network's founder holds `sponsors` (the group page's rule, with the
     * founder in the Primary Organizer's place; PRD §12 q917).
     */
    sponsors: z.array(PublicSponsorSchema),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Network = z.infer<typeof NetworkSchema>;

/** `GET /admin/networks/:id` — the row, with who founded and who decided. */
export const AdminNetworkSchema = NetworkSchema.extend({
  ownerUserId: IdSchema.nullable(),
  decidedBy: IdSchema.nullable(),
  decidedAt: IsoDateTimeSchema.nullable(),
  decisionNote: z.string().nullable(),
  activeGroupCount: z.int().min(0),
  adminCount: z.int().min(0),
}).strict();
export type AdminNetwork = z.infer<typeof AdminNetworkSchema>;

export const AdminNetworkListItemSchema = z
  .object({
    id: IdSchema,
    slug: z.string(),
    name: z.string(),
    status: NetworkStatusSchema,
    activeGroupCount: z.int().min(0),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type AdminNetworkListItem = z.infer<typeof AdminNetworkListItemSchema>;

export const AdminNetworkListSchema = z
  .object({ items: z.array(AdminNetworkListItemSchema), nextCursor: z.string().nullable() })
  .strict();
export type AdminNetworkList = z.infer<typeof AdminNetworkListSchema>;

/**
 * `GET /admin/networks/:id/admins` (P100g) — the Network Admins as an
 * operator sees them: who, who granted it and when. Ids only, never an
 * address (the P85e rule for a list about people); the console links each id
 * to the account's own page.
 */
export const AdminNetworkAdminSchema = z
  .object({
    assignmentId: IdSchema,
    userId: IdSchema,
    grantedBy: IdSchema.nullable(),
    grantedAt: IsoDateTimeSchema,
  })
  .strict();
export type AdminNetworkAdmin = z.infer<typeof AdminNetworkAdminSchema>;
export const AdminNetworkAdminListSchema = z
  .object({ items: z.array(AdminNetworkAdminSchema) })
  .strict();
export type AdminNetworkAdminList = z.infer<typeof AdminNetworkAdminListSchema>;

/** `GET /me/networks` — the networks the caller administers, the `MyGroupSchema` twin. */
export const MyNetworkSchema = z
  .object({
    id: IdSchema,
    slug: z.string(),
    name: z.string(),
    status: NetworkStatusSchema,
    activeGroupCount: z.int().min(0),
    /** Network-scoped role keys held **at this network**. */
    roles: z.array(z.string()),
    /** What those roles confer **here**. The console gates on these. */
    permissions: z.array(z.string()),
  })
  .strict();
export type MyNetwork = z.infer<typeof MyNetworkSchema>;
export const MyNetworksSchema = z.object({ items: z.array(MyNetworkSchema) }).strict();
export type MyNetworks = z.infer<typeof MyNetworksSchema>;

/** One group's standing with a network, as the network's admins see it. */
export const NetworkMembershipSchema = z
  .object({
    id: IdSchema,
    networkId: IdSchema,
    groupId: IdSchema,
    groupSlug: z.string(),
    groupName: z.string(),
    groupStatus: GroupStatusSchema,
    status: NetworkGroupStatusSchema,
    invitedAt: IsoDateTimeSchema,
    joinedAt: IsoDateTimeSchema.nullable(),
    endedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type NetworkMembership = z.infer<typeof NetworkMembershipSchema>;
export const NetworkMembershipListSchema = z
  .object({ items: z.array(NetworkMembershipSchema) })
  .strict();
export type NetworkMembershipList = z.infer<typeof NetworkMembershipListSchema>;

/** One invitation, as the invited group's Primary Organizer sees it. */
export const NetworkInvitationSchema = z
  .object({
    id: IdSchema,
    networkId: IdSchema,
    networkSlug: z.string(),
    networkName: z.string(),
    groupId: IdSchema,
    status: NetworkGroupStatusSchema,
    invitedAt: IsoDateTimeSchema,
  })
  .strict();
export type NetworkInvitation = z.infer<typeof NetworkInvitationSchema>;
export const NetworkInvitationListSchema = z
  .object({ items: z.array(NetworkInvitationSchema) })
  .strict();
export type NetworkInvitationList = z.infer<typeof NetworkInvitationListSchema>;

/**
 * `GET /groups/:groupId/network` — the network this group is in now, as its
 * Primary Organizer sees it (P100f). `null` when it is in none. Added for the
 * group console's "leave" control: nothing else told the group's own owner
 * which network it had joined.
 */
export const GroupNetworkSchema = z
  .object({ membership: NetworkInvitationSchema.nullable() })
  .strict();
export type GroupNetwork = z.infer<typeof GroupNetworkSchema>;

/**
 * §27's "local organizers": the organizer grants at each group in the network
 * (q908). Derived, not a role — a network's local organizers are its groups'
 * organizers, and a second role would be a second list to keep in step.
 */
export const NetworkLocalOrganizerSchema = z
  .object({
    groupId: IdSchema,
    groupName: z.string(),
    userId: IdSchema,
    role: z.string(),
  })
  .strict();
export type NetworkLocalOrganizer = z.infer<typeof NetworkLocalOrganizerSchema>;
export const NetworkLocalOrganizerListSchema = z
  .object({ items: z.array(NetworkLocalOrganizerSchema) })
  .strict();
export type NetworkLocalOrganizerList = z.infer<typeof NetworkLocalOrganizerListSchema>;

/* ----------------------------------------------------------------- inputs */

/*
 * Ceilings only, the `GroupCreateInputSchema` arrangement: the product limits
 * (`group.name_max_length`, `group.slug_rules`, `group.max_social_links`,
 * `group.allowed_domains`, `sponsor.url_policy`) are config rows the API
 * resolves, and restating them here would be a second answer that drifts.
 */

const NetworkLinkInputSchema = z
  .object({ label: z.string().trim().min(1).max(60), url: z.url().max(2_000) })
  .strict();

export const NetworkCreateInputSchema = z
  .object({
    name: z.string().trim().min(1).max(500),
    slug: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(100_000).optional(),
    websiteUrl: z.url().max(2_048).optional(),
    socialLinks: z.array(NetworkLinkInputSchema).max(50).optional(),
  })
  .strict();
export type NetworkCreateInput = z.infer<typeof NetworkCreateInputSchema>;

/** Absent leaves a field alone; `null` clears it. */
export const NetworkUpdateInputSchema = z
  .object({
    name: z.string().trim().min(1).max(500).optional(),
    slug: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(100_000).nullable().optional(),
    websiteUrl: z.url().max(2_048).nullable().optional(),
    socialLinks: z.array(NetworkLinkInputSchema).max(50).optional(),
    logoMediaId: IdSchema.nullable().optional(),
    headerMediaId: IdSchema.nullable().optional(),
  })
  .strict();
export type NetworkUpdateInput = z.infer<typeof NetworkUpdateInputSchema>;

export const NetworkGroupInviteInputSchema = z.object({ groupId: IdSchema }).strict();
export type NetworkGroupInviteInput = z.infer<typeof NetworkGroupInviteInputSchema>;

export const NetworkAdminGrantInputSchema = z.object({ userId: IdSchema }).strict();
export type NetworkAdminGrantInput = z.infer<typeof NetworkAdminGrantInputSchema>;

export const NetworkDecisionInputSchema = z
  .object({ decision: NetworkDecisionSchema, note: z.string().trim().max(2_000).optional() })
  .strict();
export type NetworkDecisionInput = z.infer<typeof NetworkDecisionInputSchema>;
