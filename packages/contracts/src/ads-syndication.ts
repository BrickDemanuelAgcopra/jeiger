/**
 * Syndicated / off-platform advertising — a business's campaign carried to
 * third-party ad networks (P106e · `MON-3` "syndicated and email ads";
 * feature map §39 "Syndicated / off-platform advertising": businesses
 * "opt-in to network reach"; the admin "third-party network integrations,
 * revenue-share with networks, syndication reporting"; ADR-166).
 *
 * ## The shape
 *
 * - A **network** is a row the Super Admin keeps (`ad_networks`) naming the
 *   **adapter** that talks to it. Adapters register with the ads module's
 *   `AdNetworkRegistry`; **none ships** — the integration is a port, and a
 *   network whose adapter is not registered cannot be activated.
 * - A business **opts a campaign in** to network reach. While the campaign is
 *   live (the candidate cache's definition: approved, paid up, its subject
 *   live), the switch is on and the network is active, the campaign is
 *   synced to every active network; otherwise it is withdrawn.
 *   {@link syndicationActionFor} is that rule.
 * - Each day the networks report delivery. The **revenue share** — what the
 *   network keeps of the gross — is the `ad_syndication_share` fee-schedule
 *   row keyed on the network (`partner_id`), fixed on the day's row the first
 *   time it is reported, and capped at the gross ({@link syndicationShareOf}).
 */

import { z } from 'zod';

import type { AdCampaign, AdCampaignStatus } from './ads.js';
import { referralCommissionOf, type ReferralFeeTerms } from './certified-partners.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema, MinorUnitsSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Vocabulary
 * ---------------------------------------------------------------------------
 */

export const AD_NETWORK_STATUSES = ['draft', 'active', 'retired'] as const;
export const AdNetworkStatusSchema = z.enum(AD_NETWORK_STATUSES);
export type AdNetworkStatus = z.infer<typeof AdNetworkStatusSchema>;

/** Retiring is final: a network JEIGER left is a new row if it comes back. */
export const AD_NETWORK_TRANSITIONS: Readonly<Record<AdNetworkStatus, readonly AdNetworkStatus[]>> =
  {
    draft: ['active', 'retired'],
    active: ['retired'],
    retired: [],
  };

export function canTransitionAdNetwork(from: AdNetworkStatus, to: AdNetworkStatus): boolean {
  return AD_NETWORK_TRANSITIONS[from].includes(to);
}

/** Where one campaign stands with one network. */
export const AD_SYNDICATION_STATUSES = ['pending', 'synced', 'withdrawn', 'failed'] as const;
export const AdSyndicationStatusSchema = z.enum(AD_SYNDICATION_STATUSES);
export type AdSyndicationStatus = z.infer<typeof AdSyndicationStatusSchema>;

/** A network's key and an adapter's key: lower-case, a letter first. */
export const AD_NETWORK_KEY_PATTERN = /^[a-z][a-z0-9_]{1,39}$/u;
export const AD_NETWORK_NAME_MAX = 80;
export const AD_NETWORK_REF_MAX = 200;

/**
 * A campaign that can never run again: it is neither carried to a network nor
 * booked into an email. Here rather than in the service (P106q) so the
 * dashboard draws Opt in and the booking form's campaigns from the list the
 * service refuses on.
 */
export const AD_CLOSED_CAMPAIGN_STATUSES = [
  'rejected',
  'cancelled',
  'completed',
] as const satisfies readonly AdCampaignStatus[];

/**
 * Whether a campaign may reach partner networks or be booked into an email —
 * an auction campaign that can still run (`campaign_not_eligible` otherwise).
 */
export function campaignCanSyndicate(campaign: Pick<AdCampaign, 'kind' | 'status'>): boolean {
  return (
    campaign.kind === 'auction' &&
    !(AD_CLOSED_CAMPAIGN_STATUSES as readonly AdCampaignStatus[]).includes(campaign.status)
  );
}

/*
 * ---------------------------------------------------------------------------
 * Requests
 * ---------------------------------------------------------------------------
 */

const KeySchema = z.string().regex(AD_NETWORK_KEY_PATTERN, 'Lower-case letters, digits and _');

export const AdNetworkWriteSchema = z
  .object({
    key: KeySchema,
    name: z.string().trim().min(1).max(AD_NETWORK_NAME_MAX),
    adapter: KeySchema,
  })
  .strict();
export type AdNetworkWrite = z.infer<typeof AdNetworkWriteSchema>;

export const AdNetworkPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(AD_NETWORK_NAME_MAX).optional(),
    adapter: KeySchema.optional(),
  })
  .strict()
  .refine((patch) => patch.name !== undefined || patch.adapter !== undefined, {
    message: 'Change the name or the adapter.',
  });
export type AdNetworkPatch = z.infer<typeof AdNetworkPatchSchema>;

/*
 * ---------------------------------------------------------------------------
 * What an adapter answers — untrusted, so parsed
 * ---------------------------------------------------------------------------
 */

/** One campaign's delivery on one day, as a network reports it. */
export const AdNetworkDeliveryRowSchema = z
  .object({
    externalRef: z.string().min(1).max(AD_NETWORK_REF_MAX),
    impressions: z.int().nonnegative(),
    clicks: z.int().nonnegative(),
    grossMinor: MinorUnitsSchema.nonnegative(),
    currency: CurrencyCodeSchema,
  })
  .strict();
export type AdNetworkDeliveryRow = z.infer<typeof AdNetworkDeliveryRowSchema>;

/*
 * ---------------------------------------------------------------------------
 * Rules
 * ---------------------------------------------------------------------------
 */

/** Everything the sync decides on, for one campaign and one network. */
export interface SyndicationFacts {
  /** The switch (`ads_syndication`, and `ads` under it). */
  readonly switchedOn: boolean;
  /** Opted in and not withdrawn. */
  readonly optedIn: boolean;
  /** In the candidate cache: approved, active, paid up, its subject live. */
  readonly campaignLive: boolean;
  readonly networkActive: boolean;
  readonly adapterRegistered: boolean;
}

export type SyndicationAction = 'sync' | 'withdraw' | 'none';

/** Whether the campaign should be running at the network now. */
export function syndicationWanted(facts: SyndicationFacts): boolean {
  return (
    facts.switchedOn &&
    facts.optedIn &&
    facts.campaignLive &&
    facts.networkActive &&
    facts.adapterRegistered
  );
}

/**
 * What the sweep does about one pair.
 *
 * - wanted and not `synced` → `sync` (a `failed` row is retried the same way);
 * - `synced` and not wanted → `withdraw`, **if the adapter is there to tell** —
 *   with no adapter there is nobody to call, so the row stays `synced` and is
 *   withdrawn when it returns;
 * - anything else → `none`.
 */
export function syndicationActionFor(
  current: AdSyndicationStatus | null,
  facts: SyndicationFacts,
): SyndicationAction {
  const wanted = syndicationWanted(facts);
  if (wanted) return current === 'synced' ? 'none' : 'sync';
  if (current === 'synced' && facts.adapterRegistered) return 'withdraw';
  return 'none';
}

export interface SyndicationShare {
  readonly networkShareMinor: number;
  readonly netMinor: number;
}

/**
 * What a network keeps of a day's gross under the fixed terms, and what is
 * left. The fee engine's arithmetic, **capped at the gross** (a fixed fee or a
 * `min` floor never makes a network's share exceed what was spent); no terms,
 * no share — the row is then reported unpriced.
 */
export function syndicationShareOf(
  terms: Pick<ReferralFeeTerms, 'feeType' | 'value' | 'tiers' | 'min' | 'max'> | null,
  grossMinor: number,
): SyndicationShare {
  const share = referralCommissionOf(terms, grossMinor).feeAmount;
  return { networkShareMinor: share, netMinor: grossMinor - share };
}

/*
 * ---------------------------------------------------------------------------
 * Wire
 * ---------------------------------------------------------------------------
 */

export const AdNetworkSchema = z
  .object({
    id: IdSchema,
    key: z.string(),
    name: z.string(),
    adapter: z.string(),
    status: AdNetworkStatusSchema,
    /** Whether this process has the adapter the row names. */
    adapterRegistered: z.boolean(),
    createdAt: IsoDateTimeSchema,
    activatedAt: IsoDateTimeSchema.nullable(),
    retiredAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type AdNetwork = z.infer<typeof AdNetworkSchema>;

export const AdNetworkListSchema = z
  .object({ items: z.array(AdNetworkSchema), adapters: z.array(z.string()) })
  .strict();
export type AdNetworkList = z.infer<typeof AdNetworkListSchema>;

/** A campaign's network reach, as its business sees it: delivery and spend, never the share. */
export const AdNetworkReachSchema = z
  .object({
    campaignId: IdSchema,
    /** The switch is on, so opting in does something. */
    available: z.boolean(),
    optedIn: z.boolean(),
    optedInAt: IsoDateTimeSchema.nullable(),
    withdrawnAt: IsoDateTimeSchema.nullable(),
    currency: CurrencyCodeSchema,
    networks: z.array(
      z
        .object({
          networkId: IdSchema,
          name: z.string(),
          status: AdSyndicationStatusSchema,
          syncedAt: IsoDateTimeSchema.nullable(),
        })
        .strict(),
    ),
    days: z.array(
      z
        .object({
          day: z.iso.date(),
          networkId: IdSchema,
          impressions: z.int().nonnegative(),
          clicks: z.int().nonnegative(),
          spendMinor: MinorUnitsSchema.nonnegative(),
        })
        .strict(),
    ),
  })
  .strict();
export type AdNetworkReach = z.infer<typeof AdNetworkReachSchema>;

/** One network's day in one currency, for the Super Admin. */
export const AdSyndicationReportRowSchema = z
  .object({
    day: z.iso.date(),
    networkId: IdSchema,
    networkName: z.string(),
    currency: CurrencyCodeSchema,
    campaigns: z.int().nonnegative(),
    impressions: z.int().nonnegative(),
    clicks: z.int().nonnegative(),
    grossMinor: MinorUnitsSchema.nonnegative(),
    networkShareMinor: MinorUnitsSchema.nonnegative(),
    netMinor: MinorUnitsSchema.nonnegative(),
    /** Campaign-days reported with no `ad_syndication_share` row in force: share 0. */
    unpriced: z.int().nonnegative(),
  })
  .strict();
export type AdSyndicationReportRow = z.infer<typeof AdSyndicationReportRowSchema>;

export const AdSyndicationReportSchema = z
  .object({
    from: z.iso.date(),
    to: z.iso.date(),
    rows: z.array(AdSyndicationReportRowSchema),
  })
  .strict();
export type AdSyndicationReport = z.infer<typeof AdSyndicationReportSchema>;
