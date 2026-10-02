/* oxlint-disable no-await-in-loop -- each step must see what the previous one stored. */
/**
 * **Acceptance — attribution tests** (P101d · `ADS-3`; TASK-101d; ADR-144):
 * a conversion is attributed **once**, **inside the window**, **to the unit
 * that was served**; a **forged** or **late** one is refused. Then the same
 * for Store Visits and call tracking.
 *
 * Everything that decides is real: `GET /ads/serve` (`AdsController`),
 * `AdServer`, `AdCandidateCache`, `EnterpriseServingService`, the Redis
 * counters, `ClickService`, `POST /ads/conversions` (`ConversionsController`
 * over a raw body), `OfflineConversionService`, `AdsEventListener`,
 * `CallTrackingService` and its webhook controller. The stores, the
 * organization port, the vault and the telephony adapter are in-memory — the
 * SQL is the integration suite's (`ads-offline-attribution.integration.test.ts`).
 */

import { ForbiddenException, HttpException } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  AD_COUNTER_CODE_ALPHABET,
  AdConversionReceiptSchema,
  AdCounterCodeSchema,
  AdServeResponseSchema,
  formatCounterCode,
  AdTargetingSchema,
  CLOSED_AD_INVENTORY,
  campaignDayOf,
  type AdContractBillingStatus,
  type AdContractStatus,
  type AdInventory,
  type AdPlacement,
  type BrandLocation,
  type CallAction,
  type DomainEventEnvelope,
} from '@jeiger/contracts';
import { signWebhookPayload } from '@jeiger/contracts/webhook-crypto';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { AdsController } from '../../../src/modules/ads/ads.controller.js';
import { adKeys } from '../../../src/modules/ads/ads.constants.js';
import { AdServeQueryDto } from '../../../src/modules/ads/ads.dto.js';
import { AdsEventListener } from '../../../src/modules/ads/ads.listener.js';
import type {
  AttributionDayRow,
  ConversionKeyRow,
  NewOfflineConversion,
  NewTrackedCall,
  TrackingNumberRow,
} from '../../../src/modules/ads/attribution/attribution.store.js';
import { CallTrackingWebhookController } from '../../../src/modules/ads/attribution/call-tracking-webhook.controller.js';
import { CallTrackingService } from '../../../src/modules/ads/attribution/call-tracking.service.js';
import { ConversionKeysService } from '../../../src/modules/ads/attribution/conversion-keys.service.js';
import { ConversionsController } from '../../../src/modules/ads/attribution/conversions.controller.js';
import { CounterCodeRequestDto } from '../../../src/modules/ads/attribution/attribution.dto.js';
import {
  BusinessCounterCodesController,
  CounterCodesController,
} from '../../../src/modules/ads/attribution/counter-codes.controller.js';
import { OfflineConversionService } from '../../../src/modules/ads/attribution/offline-conversion.service.js';
import type {
  AdCampaignRow,
  AdContractLineRow,
  AdContractRow,
} from '../../../src/modules/ads/entities/ads.entities.js';
import type { ContractWithLines } from '../../../src/modules/ads/enterprise/enterprise-ads.store.js';
import { EnterpriseServingService } from '../../../src/modules/ads/enterprise/enterprise-serving.service.js';
import { AdCandidateCache } from '../../../src/modules/ads/serving/ad-candidate.cache.js';
import { AdCountersService } from '../../../src/modules/ads/serving/ad-counters.service.js';
import { AdServer } from '../../../src/modules/ads/serving/ad-server.service.js';
import { ClickService } from '../../../src/modules/ads/serving/click.service.js';
import { ViewerKeysService } from '../../../src/modules/ads/serving/viewer-keys.service.js';
import type { TelephonyEvent } from '../../../src/modules/ai/receptionist/telephony/telephony.port.js';
import type { OrganizationLocationFacts } from '../../../src/modules/business/organizations/organization-locations.port.js';
import type { CredentialField } from '../../../src/modules/identity/crypto/credential-vault.port.js';
import { FakeTelephony, heard } from '../ai/receptionist/support/receptionist-fakes.js';
import { FakeAdsRedis, FakeEntitlements, FakeFlags, fakeConfig } from './support/ads-fakes.js';

const NOW = new Date('2026-11-10T12:00:00Z');
const DAY = campaignDayOf(NOW, 'Europe/London').day;
const HOUR = 3_600_000;
/** `ads.attribution_window_hours` and `ads.offline_attribution.reportLagHours`, the catalogue's. */
const WINDOW_HOURS = 24;
const LAG_HOURS = 72;

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

const id = (n: number) => `10d10d10-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = id(1);
const OTHER_ORG = id(2);
const FOUNDER = id(3);
const LOC_A = id(11);
const LOC_B = id(12);
const PRODUCT_A = id(21);
const VIEWER = id(41);
const STRANGER = id(42);
const COUNTRY = id(51);
const CITY_A = id(52);
const CITY_B = id(53);
const SHOWCASE_LINE = id(701);
const SPOTLIGHT_LINE = id(702);

const LINEAGE: Record<string, string[]> = {
  [CITY_A]: [COUNTRY, CITY_A],
  [CITY_B]: [COUNTRY, CITY_B],
};
const PHONE_A = '+442071230001';
const PHONES: Record<string, string | null> = { [LOC_A]: PHONE_A, [LOC_B]: null };

/* ------------------------------------------------------------- fixtures */

function contract(): ContractWithLines {
  const row = {
    id: id(900),
    organizationId: ORG,
    status: 'active' as AdContractStatus,
    billingStatus: 'active' as AdContractBillingStatus,
    currency: 'GBP',
    timezone: 'Europe/London',
    invoicePeriod: 'monthly' as const,
    netDays: 30,
    startsOn: '2026-11-01',
    endsOn: null,
    note: null,
    billingUserId: FOUNDER,
    acceptedBy: FOUNDER,
    acceptedAt: new Date('2026-10-20T09:00:00Z'),
    endedBy: null,
    endedAt: null,
    endNote: null,
    createdBy: null,
    createdAt: new Date('2026-10-15T09:00:00Z'),
    updatedAt: new Date('2026-10-20T09:00:00Z'),
  } satisfies AdContractRow;
  const line = (lineId: string, product: 'showcase' | 'spotlight'): AdContractLineRow => ({
    id: lineId,
    contractId: row.id,
    product,
    pricing: 'flat_monthly',
    priceMinor: '100000',
    dailyCapMinor: null,
    locationIds: [],
  });
  return {
    contract: row,
    lines: [line(SHOWCASE_LINE, 'showcase'), line(SPOTLIGHT_LINE, 'spotlight')],
  };
}

function campaign(n: number, over: Partial<AdCampaignRow>): AdCampaignRow {
  return {
    id: id(500 + n),
    businessId: null,
    organizerUserId: null,
    organizationId: ORG,
    contractLineId: SHOWCASE_LINE,
    enterpriseProduct: 'showcase',
    audienceId: null,
    kind: 'enterprise',
    status: 'active',
    name: `Campaign ${n}`,
    objective: 'traffic',
    placements: ['search'],
    targeting: AdTargetingSchema.parse({}),
    bidModel: null,
    bidMinor: null,
    dailyBudgetMinor: null,
    monthlyBudgetMinor: null,
    pacing: 'asap',
    impressionsPerDay: null,
    clicksPerDay: null,
    currency: 'GBP',
    timezone: 'Europe/London',
    region: null,
    startsAt: null,
    endsAt: null,
    packageId: null,
    priceMinor: null,
    durationDays: null,
    paymentTransactionId: null,
    headline: `Visit ${n}`,
    body: null,
    imageMediaId: null,
    cta: 'view',
    reviewStatus: 'approved',
    reviewNote: null,
    quality: '1',
    statusNote: null,
    createdBy: null,
    createdAt: NOW,
    updatedAt: NOW,
    subjectType: 'organization',
    subjectId: ORG,
    ...over,
  };
}

/** The brand Showcase, drawn as whichever location is in the city searched. */
const BRAND = campaign(1, {});
/** A Spotlight on a product of location A, in the masonry. */
const SPOTLIGHT = campaign(2, {
  contractLineId: SPOTLIGHT_LINE,
  enterpriseProduct: 'spotlight',
  placements: ['home_masonry'],
  subjectType: 'product',
  subjectId: PRODUCT_A,
});

/** `CREDENTIAL_VAULT` with a readable envelope that remembers what it was sealed as. */
const vault = {
  seal: (field: CredentialField, value: string) => Buffer.from(`${field}|${value}`),
  open: (field: CredentialField, envelope: Buffer) => {
    const [sealedAs, value] = envelope.toString('utf8').split('|');
    if (sealedAs !== field) throw new Error(`sealed as ${String(sealedAs)}, opened as ${field}`);
    return value ?? '';
  },
};

/** `AttributionStore` in memory, with its two unique keys and its partial unique indexes. */
class MemoryAttributionStore {
  readonly keys: ConversionKeyRow[] = [];
  readonly conversions: NewOfflineConversion[] = [];
  readonly numbers: TrackingNumberRow[] = [];
  readonly calls: (NewTrackedCall & { durationSeconds: number | null })[] = [];
  campaignStatus: (campaignId: string) => string = () => 'active';
  private sequence = 0;

  private next(): string {
    this.sequence += 1;
    return `0000000d-0000-4000-8000-${String(this.sequence).padStart(12, '0')}`;
  }

  async insertKey(organizationId: string, sealed: Buffer, hint: string) {
    const row: ConversionKeyRow = {
      id: this.next(),
      organizationId,
      secretEncrypted: sealed,
      secretHint: hint,
      createdAt: new Date(),
      lastUsedAt: null,
      revokedAt: null,
    };
    this.keys.push(row);
    return row;
  }
  async keysOf(organizationId: string) {
    return this.keys.filter((key) => key.organizationId === organizationId);
  }
  async activeKeyCount(organizationId: string) {
    return this.keys.filter((key) => key.organizationId === organizationId && !key.revokedAt)
      .length;
  }
  async findKey(keyId: string) {
    return this.keys.find((key) => key.id === keyId) ?? null;
  }
  async revokeKey(organizationId: string, keyId: string) {
    const index = this.keys.findIndex(
      (key) => key.id === keyId && key.organizationId === organizationId && !key.revokedAt,
    );
    if (index < 0) return false;
    this.keys[index] = { ...this.keys[index]!, revokedAt: new Date() };
    return true;
  }
  async touchKey(): Promise<void> {}

  async insertConversion(conversion: NewOfflineConversion) {
    const taken = this.conversions.some(
      (row) =>
        row.impressionId === conversion.impressionId ||
        (conversion.externalId !== null &&
          row.organizationId === conversion.organizationId &&
          row.externalId === conversion.externalId),
    );
    if (taken) return false;
    this.conversions.push(conversion);
    return true;
  }

  async insertNumber(number: Omit<TrackingNumberRow, 'id' | 'createdAt' | 'releasedAt'>) {
    const clash = this.numbers.some(
      (row) =>
        row.releasedAt === null &&
        (row.number === number.number ||
          (row.campaignId === number.campaignId && row.businessId === number.businessId)),
    );
    if (clash) return null;
    const row: TrackingNumberRow = {
      ...number,
      id: this.next(),
      createdAt: new Date(),
      releasedAt: null,
    };
    this.numbers.push(row);
    return row;
  }
  async liveNumberOf(campaignId: string, businessId: string) {
    return (
      this.numbers.find(
        (row) => row.campaignId === campaignId && row.businessId === businessId && !row.releasedAt,
      ) ?? null
    );
  }
  async liveNumberByE164(number: string) {
    return this.numbers.find((row) => row.number === number && !row.releasedAt) ?? null;
  }
  async findNumber(numberId: string) {
    return this.numbers.find((row) => row.id === numberId) ?? null;
  }
  async numbersOf(filter: { campaignId?: string }) {
    return this.numbers.filter(
      (row) => filter.campaignId === undefined || row.campaignId === filter.campaignId,
    );
  }
  async liveNumbers() {
    return this.numbers.filter((row) => row.releasedAt === null);
  }
  async numbersOfEndedCampaigns() {
    return this.numbers.filter(
      (row) =>
        row.releasedAt === null &&
        ['completed', 'cancelled', 'rejected'].includes(this.campaignStatus(row.campaignId)),
    );
  }
  async markReleased(numberId: string) {
    const index = this.numbers.findIndex((row) => row.id === numberId && !row.releasedAt);
    if (index < 0) return false;
    this.numbers[index] = { ...this.numbers[index]!, releasedAt: new Date() };
    return true;
  }
  /** Ids released here that the provider has taken back too. */
  readonly providerReleased = new Set<string>();
  async numbersAwaitingProvider() {
    return this.numbers.filter(
      (row) => row.releasedAt !== null && !this.providerReleased.has(row.id),
    );
  }
  async markProviderReleased(numberId: string) {
    this.providerReleased.add(numberId);
  }

  async insertCall(call: NewTrackedCall) {
    if (this.calls.some((row) => row.provider === call.provider && row.callRef === call.callRef))
      return false;
    this.calls.push({ ...call, durationSeconds: null });
    return true;
  }
  async setCallDuration(provider: string, callRef: string, seconds: number) {
    for (const row of this.calls)
      if (row.provider === provider && row.callRef === callRef) row.durationSeconds = seconds;
  }
  async figuresBetween(): Promise<AttributionDayRow[]> {
    return [];
  }
}

interface World {
  readonly campaigns: AdCampaignRow[];
  /** location → city, for the organization's active locations. */
  readonly locations: Map<string, string>;
}

function harness(state: World = { campaigns: [BRAND, SPOTLIGHT], locations: defaultLocations() }) {
  const redis = new FakeAdsRedis();
  const counters = new AdCountersService(redis);
  const viewers = new ViewerKeysService(counters);
  const flags = new FakeFlags();
  const config = fakeConfig({ 'ads.inventory': openEverywhere() });
  const store = new MemoryAttributionStore();
  store.campaignStatus = (campaignId) =>
    state.campaigns.find((row) => row.id === campaignId)?.status ?? 'cancelled';

  const organizations = {
    activeLocationsOf: async (organizationId: string): Promise<OrganizationLocationFacts[]> =>
      organizationId !== ORG
        ? []
        : [...state.locations.keys()].map((businessId) => ({
            businessId,
            name: businessId,
            storeCode: null,
            phone: PHONES[businessId] ?? null,
          })),
  };
  const subjects = {
    organizationOf: async (organizationId: string) =>
      organizationId === ORG
        ? { id: ORG, name: 'Brand', status: 'active', ownerUserId: FOUNDER }
        : null,
    brandLocations: async (organizationId: string): Promise<BrandLocation[]> =>
      organizationId !== ORG
        ? []
        : [...state.locations].map(([businessId, city]) => ({
            businessId,
            placeIds: LINEAGE[city] ?? [city],
          })),
    listingOf: async (subject: { type: string; id: string }) =>
      subject.type === 'business' ? subject.id : subject.id === PRODUCT_A ? LOC_A : null,
    liveSubjects: async (asked: { type: string; id: string }[]) =>
      new Set(asked.map((subject) => `${subject.type}:${subject.id}`)),
    placeOf: async () => ({ region: 'GB', timezone: 'Europe/London' }),
  };
  const enterprise = new EnterpriseServingService(
    { activeContracts: async () => [contract()] } as never,
    subjects as never,
    new FakeEntitlements(new Set(['enterprise.ads'])) as never,
    { rolesOf: async () => [] } as never,
    store as never,
  );
  const cache = new AdCandidateCache(
    {
      servingCampaigns: async () => state.campaigns.filter((row) => row.status === 'active'),
      advertisersOfStatus: async () => new Map(),
      performanceSince: async () => new Map(),
    } as never,
    subjects as never,
    {} as never,
    config as never,
    enterprise,
  );
  const server = new AdServer(
    cache,
    counters,
    viewers,
    flags as never,
    new FakeEntitlements(new Set()) as never,
    config as never,
  );
  const ads = new AdsController(
    server,
    {} as never,
    {} as never,
    {
      ancestors: async (place: string) => (LINEAGE[place] ?? [place]).map((node) => ({ id: node })),
    } as never,
    { cardsFor: async () => new Map() } as never,
  );
  const offline = new OfflineConversionService(
    store as never,
    counters,
    config as never,
    flags as never,
    vault,
  );
  const clicks = new ClickService(
    counters,
    viewers,
    { grantsOf: async () => [] } as never,
    config as never,
    offline,
  );
  const keys = new ConversionKeysService(store as never, config as never, flags as never, vault);
  const conversions = new ConversionsController(offline);
  const counterCodes = new CounterCodesController(offline);
  const tills = new BusinessCounterCodesController(offline);
  const listener = new AdsEventListener(
    {} as never,
    {} as never,
    counters,
    config as never,
    offline,
  );
  const telephony = new FakeTelephony();
  const registry = {
    preferred: async () => telephony,
    byName: (name: string) => (name === telephony.name ? telephony : undefined),
  };
  const calls = new CallTrackingService(
    store as never,
    {
      findCampaign: async (campaignId: string) =>
        state.campaigns.find((row) => row.id === campaignId) ?? null,
    } as never,
    {
      findLine: async (lineId: string) =>
        contract().lines.find((line) => line.id === lineId) ?? null,
    } as never,
    subjects as never,
    registry as never,
    config as never,
    flags as never,
    organizations as never,
  );

  /** `GET /ads/serve` as the viewer, parsed with the schema every client parses it with. */
  const serve = async (query: Record<string, unknown>, viewer: string | null = VIEWER) => {
    cache.invalidate();
    const dto = plainToInstance(AdServeQueryDto, query);
    expect(validateSync(dto)).toEqual([]);
    const answer = await ads.serve(
      {
        ...(viewer === null ? {} : { user: { id: viewer } }),
        ip: '203.0.113.9',
        headers: { 'user-agent': 'test' },
        geo: { country: 'GB' },
      } as never,
      dto,
    );
    return AdServeResponseSchema.parse(answer);
  };
  /** A unit served in city A's search and clicked five seconds later. */
  const servedAndClicked = async (viewer: string | null = VIEWER) => {
    const [unit] = (await serve({ placement: 'search', locationId: CITY_A }, viewer)).units;
    if (unit === undefined) throw new Error('nothing was served');
    await clicks.click({
      impressionId: unit.impressionId,
      ...(viewer === null ? {} : { userId: viewer }),
      ip: '203.0.113.9',
      userAgent: 'test',
      now: new Date(NOW.getTime() + 5000),
    });
    return unit;
  };
  const conversionsOf = (campaignId: string, placement: AdPlacement = 'search') =>
    redis.number(adKeys.stat('conv', campaignId, DAY, placement));

  /** A signed `POST /ads/conversions`, its answer parsed, or the refusal's status and reason. */
  const report = async (
    key: { id: string; secret: string },
    body: unknown,
    options: { signedAt?: Date; signBody?: string; keyId?: string; receivedAt?: string } = {},
  ) => {
    // The report arrives three hours after the serve unless a test says otherwise.
    const receivedAt = new Date(options.receivedAt ?? at(3));
    const raw = JSON.stringify(body);
    const signature = signWebhookPayload(
      key.secret,
      options.signBody ?? raw,
      options.signedAt ?? receivedAt,
    );
    vi.setSystemTime(receivedAt);
    try {
      const answer = await conversions.report(
        { rawBody: Buffer.from(raw) },
        options.keyId ?? key.id,
        signature,
      );
      return { http: 200, outcome: AdConversionReceiptSchema.parse(answer).status };
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      const response = error.getResponse() as { reason?: string; timing?: string };
      return {
        http: error.getStatus(),
        reason: response.reason,
        ...(response.timing === undefined ? {} : { timing: response.timing }),
      };
    } finally {
      vi.setSystemTime(NOW);
    }
  };
  /** `POST /ads/counter-codes` at `when`, its answer parsed. */
  const counterCode = async (unitId: string, when = at(1)) => {
    vi.setSystemTime(new Date(when));
    try {
      return { http: 200, ...AdCounterCodeSchema.parse(await counterCodes.issue({ unitId })) };
    } catch (error) {
      return refusalOf(error);
    } finally {
      vi.setSystemTime(NOW);
    }
  };
  /** `POST /businesses/:id/ads/counter-codes/redeem` at `when`. */
  const redeem = async (businessId: string, code: string, when = at(2)) => {
    vi.setSystemTime(new Date(when));
    try {
      const receipt = await tills.redeem({ businessId }, { code });
      return { http: 200, outcome: AdConversionReceiptSchema.parse(receipt).status };
    } catch (error) {
      return refusalOf(error);
    } finally {
      vi.setSystemTime(NOW);
    }
  };
  const newKey = async (organizationId = ORG) => {
    const created = await keys.create(organizationId);
    return { id: created.key.id, secret: created.secret };
  };
  const envelope = (
    type: string,
    payload: Record<string, unknown>,
    at = new Date(NOW.getTime() + HOUR),
  ): DomainEventEnvelope =>
    ({
      id: id(9999),
      type,
      occurredAt: at.toISOString(),
      actor: { type: 'system', id: null },
      subject: { type: 'reservation', id: id(8888) },
      payload,
    }) as unknown as DomainEventEnvelope;

  return {
    serve,
    servedAndClicked,
    conversionsOf,
    report,
    counterCode,
    redeem,
    newKey,
    keys,
    listener,
    envelope,
    calls,
    telephony,
    registry,
    store,
    flags,
    redis,
    clicks,
    state,
  };
}

function defaultLocations(): Map<string, string> {
  return new Map([
    [LOC_A, CITY_A],
    [LOC_B, CITY_B],
  ]);
}

function openEverywhere(): AdInventory {
  const open = { enabled: true, slots: 3, frequencyCapPerDay: null, bidModels: ['cpc', 'cpm'] };
  return { ...CLOSED_AD_INVENTORY, search: open, home_masonry: open } as AdInventory;
}

/** Status and reason of a refusal, or rethrow anything else. */
function refusalOf(error: unknown) {
  if (!(error instanceof HttpException)) throw error;
  const response = error.getResponse() as { reason?: string };
  return { http: error.getStatus(), reason: response.reason };
}

/** The code an ask answered, or a failure naming the refusal (TASK-101p). */
function codeOf(answer: { code?: string } & Record<string, unknown>): string {
  if (answer.code === undefined) throw new Error(`refused: ${JSON.stringify(answer)}`);
  return answer.code;
}

/** `CounterCodeRequestDto`'s validation errors for a unit id. */
function errorsOf(unitId: unknown) {
  return validateSync(plainToInstance(CounterCodeRequestDto, { unitId }));
}

/** A refusal by the window, naming the `conversionTiming` verdict. */
const refused = (timing: string) => ({ http: 422, reason: 'outside_window', timing });

const at = (hoursAfterNow: number) => new Date(NOW.getTime() + hoursAfterNow * HOUR).toISOString();

/* ---------------------------------------------------------- Conversion API */

describe('Conversion API — attributed once, inside the window, to the unit that was served', () => {
  it('credits the clicked unit’s campaign, placement and day, once', async () => {
    const h = harness();
    const key = await h.newKey();
    const unit = await h.servedAndClicked();
    expect(unit.campaignId).toBe(BRAND.id);

    const first = await h.report(key, {
      unitId: unit.impressionId,
      conversionId: 'order-1',
      occurredAt: at(2),
    });
    expect(first).toEqual({ http: 200, outcome: 'attributed' });
    expect(h.store.conversions).toEqual([
      expect.objectContaining({
        campaignId: BRAND.id,
        organizationId: ORG,
        impressionId: unit.impressionId,
        source: 'api',
        placement: 'search',
        campaignDay: DAY,
        locationId: LOC_A,
        externalId: 'order-1',
      }),
    ]);
    expect(h.conversionsOf(BRAND.id)).toBe(1);
  });

  it('answers a replay, and a second conversion on the same unit, as duplicates that count nothing', async () => {
    const h = harness();
    const key = await h.newKey();
    const unit = await h.servedAndClicked();
    const body = { unitId: unit.impressionId, conversionId: 'order-1', occurredAt: at(2) };
    const receipts = [
      await h.report(key, body),
      await h.report(key, body),
      await h.report(key, { ...body, conversionId: 'order-2' }),
    ];
    expect(receipts).toEqual([
      { http: 200, outcome: 'attributed' },
      { http: 200, outcome: 'duplicate' },
      { http: 200, outcome: 'duplicate' },
    ]);
    expect(h.store.conversions).toHaveLength(1);
    expect(h.conversionsOf(BRAND.id)).toBe(1);
  });

  it('refuses a unit nobody clicked, an invented id, and another organization’s unit as unknown_unit', async () => {
    const h = harness();
    const key = await h.newKey();
    const [served] = (await h.serve({ placement: 'search', locationId: CITY_A })).units;
    const notClicked = await h.report(key, {
      unitId: served!.impressionId,
      conversionId: 'a',
      occurredAt: at(1),
    });
    const invented = await h.report(key, {
      unitId: 'AAAAAAAAAAAAAAAAAAAAAA',
      conversionId: 'b',
      occurredAt: at(1),
    });
    expect(notClicked).toEqual({ http: 422, reason: 'unknown_unit' });
    expect(invented).toEqual({ http: 422, reason: 'unknown_unit' });

    // A unit clicked under ORG, reported with another organization's key.
    const clicked = await h.servedAndClicked();
    const foreign = await h.report(await h.newKey(OTHER_ORG), {
      unitId: clicked.impressionId,
      conversionId: 'c',
      occurredAt: at(1),
    });
    expect(foreign).toEqual({ http: 422, reason: 'unknown_unit' });
    expect(h.store.conversions).toEqual([]);
  });

  it('refuses an invalid click’s unit: an invalid click is never a click to convert', async () => {
    const h = harness();
    const key = await h.newKey();
    const [unit] = (await h.serve({ placement: 'search', locationId: CITY_A })).units;
    // Inside `minMsAfterServe`: not a person.
    await h.clicks.click({
      impressionId: unit!.impressionId,
      userId: VIEWER,
      ip: '203.0.113.9',
      userAgent: 'test',
      now: new Date(NOW.getTime() + 10),
    });
    expect(
      await h.report(key, { unitId: unit!.impressionId, conversionId: 'x', occurredAt: at(1) }),
    ).toEqual({ http: 422, reason: 'unknown_unit' });
  });

  it('refuses a conversion before the click, after the window, from the future, or reported past the lag', async () => {
    const h = harness();
    const key = await h.newKey();
    const unit = await h.servedAndClicked();
    const report = (occurredAt: string, conversionId: string, receivedAt?: string) =>
      h.report(
        key,
        { unitId: unit.impressionId, conversionId, occurredAt },
        receivedAt === undefined ? {} : { receivedAt },
      );

    expect(await report(at(-1), 'before')).toEqual(refused('before_click'));
    expect(await report(at(WINDOW_HOURS + 1), 'after', at(WINDOW_HOURS + 2))).toEqual(
      refused('outside_window'),
    );
    // Ten minutes ahead of the server's clock: past the five-minute skew.
    expect(await report(at(3 + 1 / 6), 'future')).toEqual(refused('in_future'));
    // Inside the window but reported after the window and the lag.
    expect(await report(at(2), 'late', at(WINDOW_HOURS + LAG_HOURS + 0.5))).toEqual(
      refused('late'),
    );
    expect(h.store.conversions).toEqual([]);

    // The window's last hour, reported inside the lag, is still the unit's.
    expect(
      await report(at(WINDOW_HOURS - 0.5), 'inside', at(WINDOW_HOURS + LAG_HOURS - 1)),
    ).toEqual({ http: 200, outcome: 'attributed' });
    expect(h.store.conversions).toHaveLength(1);
  });
});

/* ------------------------------------------------------------ counter codes */
describe('Counter codes — shown by the clicker, redeemed once at the drawn location (q987)', () => {
  it('answers one code per clicked unit until its window closes, and credits it once as counter', async () => {
    const h = harness();
    const unit = await h.servedAndClicked();
    const first = await h.counterCode(unit.impressionId);
    const code = codeOf(first);
    expect(code).toMatch(new RegExp(`^[${AD_COUNTER_CODE_ALPHABET}]{8}$`, 'u'));
    // The window runs from the click, five seconds after the serve.
    expect(first).toMatchObject({
      expiresAt: new Date(NOW.getTime() + 5000 + WINDOW_HOURS * HOUR).toISOString(),
    });
    expect(await h.counterCode(unit.impressionId, at(5))).toEqual(first);
    // Asked an hour after the serve: it lives for what is left of the window.
    expect(h.redis.ttls.get(adKeys.counterCode(code))).toBe(WINDOW_HOURS * 3600 - 3600 + 5);

    // Typed at the till as read off the screen, in lower case.
    expect(await h.redeem(LOC_A, formatCounterCode(code).toLowerCase())).toEqual({
      http: 200,
      outcome: 'attributed',
    });
    expect(h.store.conversions).toEqual([
      expect.objectContaining({
        campaignId: BRAND.id,
        impressionId: unit.impressionId,
        source: 'counter',
        placement: 'search',
        campaignDay: DAY,
        locationId: LOC_A,
        externalId: null,
      }),
    ]);
    expect(h.conversionsOf(BRAND.id)).toBe(1);
    // Spent: the same code again is unknown, and nothing more is counted.
    expect(await h.redeem(LOC_A, code)).toEqual({ http: 422, reason: 'unknown_code' });
    expect(h.conversionsOf(BRAND.id)).toBe(1);
  });

  it('refuses another location’s till, a mistyped or invented code, and leaves the code redeemable', async () => {
    const h = harness();
    const unit = await h.servedAndClicked();
    const code = codeOf(await h.counterCode(unit.impressionId));
    const unknown = { http: 422, reason: 'unknown_code' };
    expect(await h.redeem(LOC_B, code)).toEqual(unknown);
    expect(await h.redeem(LOC_A, code.slice(0, 7))).toEqual(unknown);
    expect(await h.redeem(LOC_A, code === 'ZZZZZZZZ' ? 'YYYYYYYY' : 'ZZZZZZZZ')).toEqual(unknown);
    // `O` is not in the alphabet: not read as a zero, not a code.
    expect(await h.redeem(LOC_A, 'ABCD-OOOO')).toEqual(unknown);
    expect(h.store.conversions).toEqual([]);
    expect(await h.redeem(LOC_A, code)).toEqual({ http: 200, outcome: 'attributed' });
  });

  it('answers a unit that already converted another way as a duplicate that counts nothing', async () => {
    const h = harness();
    const key = await h.newKey();
    const unit = await h.servedAndClicked();
    const code = codeOf(await h.counterCode(unit.impressionId));
    await h.report(key, { unitId: unit.impressionId, conversionId: 'order-1', occurredAt: at(2) });
    expect(await h.redeem(LOC_A, code, at(4))).toEqual({ http: 200, outcome: 'duplicate' });
    expect(h.store.conversions.map((row) => row.source)).toEqual(['api']);
    expect(h.conversionsOf(BRAND.id)).toBe(1);
  });

  it('gives no code to a unit nobody clicked or an invented id, nor after the window', async () => {
    const h = harness();
    const [served] = (await h.serve({ placement: 'search', locationId: CITY_A })).units;
    const unknownUnit = { http: 422, reason: 'unknown_unit' };
    expect(await h.counterCode(served!.impressionId)).toEqual(unknownUnit);
    expect(await h.counterCode('AAAAAAAAAAAAAAAAAAAAAA')).toEqual(unknownUnit);
    const unit = await h.servedAndClicked();
    const closed = { http: 422, reason: 'outside_window' };
    expect(await h.counterCode(unit.impressionId, at(WINDOW_HOURS + 1))).toEqual(closed);
    // A code minted inside the window and typed after it is the window's refusal.
    const code = codeOf(await h.counterCode(unit.impressionId));
    expect(await h.redeem(LOC_A, code, at(WINDOW_HOURS + 1))).toEqual(closed);
    expect(h.store.conversions).toEqual([]);
  });

  it('answers both routes 404 with the flag off, and validates the unit id it is asked for', async () => {
    const h = harness();
    const unit = await h.servedAndClicked();
    const code = codeOf(await h.counterCode(unit.impressionId));
    h.flags.off.add('ads_offline_attribution');
    const off = { http: 404, reason: 'attribution_unavailable' };
    expect(await h.counterCode(unit.impressionId)).toEqual(off);
    expect(await h.redeem(LOC_A, code)).toEqual(off);
    expect(h.store.conversions).toEqual([]);

    expect(errorsOf(unit.impressionId)).toEqual([]);
    expect(errorsOf('not-an-id')).not.toEqual([]);
    expect(errorsOf(undefined)).not.toEqual([]);
  });
});

describe('Conversion API — a forged report is refused', () => {
  it('refuses a wrong secret, a tampered body, a stale signature, a revoked key and a missing key header', async () => {
    const h = harness();
    const key = await h.newKey();
    const unit = await h.servedAndClicked();
    const body = { unitId: unit.impressionId, conversionId: 'order-1', occurredAt: at(1) };

    const forged = await h.report({ id: key.id, secret: 'acsec_not-the-secret' }, body);
    const tampered = await h.report(key, body, {
      signBody: JSON.stringify({ ...body, conversionId: 'other' }),
    });
    const stale = await h.report(key, body, {
      signedAt: new Date(Date.parse(at(3)) - 10 * 60_000),
    });
    const noKey = await h.report(key, body, { keyId: 'not-a-uuid' });
    const unknownKey = await h.report(key, body, { keyId: id(4040) });
    for (const refusal of [forged, tampered, stale, noKey, unknownKey]) {
      expect(refusal).toEqual({ http: 401, reason: 'invalid_signature' });
    }

    await h.keys.revoke(ORG, key.id);
    expect(await h.report(key, body)).toEqual({ http: 401, reason: 'invalid_signature' });
    expect(h.store.conversions).toEqual([]);
    expect(h.conversionsOf(BRAND.id)).toBe(0);
  });

  it('refuses a signed body that is not a report, and everything with the flag off', async () => {
    const h = harness();
    const key = await h.newKey();
    const unit = await h.servedAndClicked();
    expect(await h.report(key, { unitId: unit.impressionId })).toEqual({
      http: 400,
      reason: 'invalid_report',
    });
    h.flags.off.add('ads_offline_attribution');
    expect(
      await h.report(key, { unitId: unit.impressionId, conversionId: 'a', occurredAt: at(1) }),
    ).toEqual({ http: 404, reason: 'attribution_unavailable' });
    await expect(h.keys.create(ORG)).rejects.toMatchObject({ reason: 'attribution_unavailable' });
  });

  it('holds at most two active keys, shows the secret once and stores it sealed', async () => {
    const h = harness();
    const created = await h.keys.create(ORG);
    expect(created.secret).toMatch(/^acsec_[A-Za-z0-9_-]{43}$/u);
    expect(created.key.secretEncrypted.toString()).toBe(
      `ad_conversion_keys.secret|${created.secret}`,
    );
    expect(created.key.secretHint).toBe(created.secret.slice(0, 10));
    await h.keys.create(ORG);
    await expect(h.keys.create(ORG)).rejects.toMatchObject({ reason: 'too_many_keys' });
    await h.keys.revoke(ORG, created.key.id);
    await expect(h.keys.create(ORG)).resolves.toBeDefined();
    await expect(h.keys.revoke(OTHER_ORG, created.key.id)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

/* ------------------------------------------------------------ Store Visits */

describe('Store Visits — a check-in where the unit was drawn, by the account that clicked it', () => {
  it('credits a reservation marked arrived at the drawn location, inside the window, once', async () => {
    const h = harness();
    const unit = await h.servedAndClicked();
    const arrived = h.envelope('reservation.updated', {
      businessId: LOC_A,
      userId: VIEWER,
      change: 'arrived',
    });
    await h.listener.onReservation(arrived);
    await h.listener.onReservation(arrived);
    await h.listener.onReservation(
      h.envelope('reservation.updated', { businessId: LOC_A, userId: VIEWER, change: 'seated' }),
    );
    expect(h.store.conversions).toEqual([
      expect.objectContaining({
        impressionId: unit.impressionId,
        source: 'store_visit',
        campaignId: BRAND.id,
        locationId: LOC_A,
        externalId: null,
      }),
    ]);
    expect(h.conversionsOf(BRAND.id)).toBe(1);

    // The same unit reported through the API afterwards is the same one conversion.
    const key = await h.newKey();
    expect(
      await h.report(key, { unitId: unit.impressionId, conversionId: 'o', occurredAt: at(2) }),
    ).toEqual({ http: 200, outcome: 'duplicate' });
    expect(h.store.conversions).toHaveLength(1);
  });

  it('credits a seated waitlist party, and not a confirmation, another location, another account, a walk-in or a late visit', async () => {
    const h = harness();
    await h.servedAndClicked();
    const visit = (type: string, payload: Record<string, unknown>, hours = 1) =>
      type === 'reservation.updated'
        ? h.listener.onReservation(h.envelope(type, payload, new Date(at(hours))))
        : h.listener.onWaitlist(h.envelope(type, payload, new Date(at(hours))));

    await visit('reservation.updated', { businessId: LOC_A, userId: VIEWER, change: 'confirmed' });
    await visit('reservation.updated', { businessId: LOC_B, userId: VIEWER, change: 'arrived' });
    await visit('reservation.updated', { businessId: LOC_A, userId: STRANGER, change: 'arrived' });
    await visit('waitlist.updated', { businessId: LOC_A, userId: null, change: 'seated' });
    await visit(
      'reservation.updated',
      { businessId: LOC_A, userId: VIEWER, change: 'arrived' },
      WINDOW_HOURS + 1,
    );
    expect(h.store.conversions).toEqual([]);

    await visit('waitlist.updated', { businessId: LOC_A, userId: VIEWER, change: 'seated' });
    expect(h.store.conversions).toEqual([expect.objectContaining({ source: 'store_visit' })]);
  });

  it('credits a Spotlight’s visit at its product’s location, and nothing with the flag off', async () => {
    const h = harness();
    const [unit] = (await h.serve({ placement: 'home_masonry' })).units;
    expect(unit?.campaignId).toBe(SPOTLIGHT.id);
    await h.clicks.click({
      impressionId: unit!.impressionId,
      userId: VIEWER,
      ip: '203.0.113.9',
      userAgent: 'test',
      now: new Date(NOW.getTime() + 5000),
    });
    h.flags.off.add('ads_offline_attribution');
    const arrived = h.envelope('reservation.updated', {
      businessId: LOC_A,
      userId: VIEWER,
      change: 'arrived',
    });
    await h.listener.onReservation(arrived);
    expect(h.store.conversions).toEqual([]);
    h.flags.off.delete('ads_offline_attribution');
    await h.listener.onReservation(arrived);
    expect(h.store.conversions).toEqual([
      expect.objectContaining({
        campaignId: SPOTLIGHT.id,
        placement: 'home_masonry',
        locationId: LOC_A,
      }),
    ]);
    expect(h.conversionsOf(SPOTLIGHT.id, 'home_masonry')).toBe(1);
  });

  it('credits only the location the unit was drawn as, whatever memo points at it', async () => {
    const h = harness();
    const unit = await h.servedAndClicked();
    // A memo at location B naming the unit drawn at A — stale or planted.
    await h.redis.set(
      adKeys.attributionBusiness(VIEWER, LOC_B),
      JSON.stringify({
        campaignId: BRAND.id,
        placement: 'search',
        day: DAY,
        month: DAY.slice(0, 7),
        impressionId: unit.impressionId,
      }),
      'EX',
      3600,
    );
    await h.listener.onReservation(
      h.envelope('reservation.updated', { businessId: LOC_B, userId: VIEWER, change: 'arrived' }),
    );
    expect(h.store.conversions).toEqual([]);
  });

  it('keeps no viewer on the unit’s memory', async () => {
    const h = harness();
    const unit = await h.servedAndClicked();
    const memo = await h.redis.get(adKeys.unitClick(unit.impressionId));
    expect(memo).not.toBeNull();
    expect(memo).not.toContain(VIEWER);
    expect(Object.keys(JSON.parse(memo!) as object).toSorted()).toEqual([
      'campaignId',
      'clickedAt',
      'day',
      'locationId',
      'month',
      'organizationId',
      'placement',
    ]);
  });
});

/* ----------------------------------------------------------- call tracking */

describe('Call tracking — a call counted against the campaign that showed the number', () => {
  it('buys a number at a covered location, shows it on units drawn there and nowhere else', async () => {
    const h = harness();
    const number = await h.calls.provision(BRAND, LOC_A);
    expect(h.telephony.provisioned).toEqual([
      {
        country: 'GB',
        voiceUrl: 'https://api.jeiger.test/api/v1/webhooks/voice/fake/tracking/incoming',
        statusUrl: 'https://api.jeiger.test/api/v1/webhooks/voice/fake/tracking/status',
      },
    ]);
    const [inA] = (await h.serve({ placement: 'search', locationId: CITY_A })).units;
    const [inB] = (await h.serve({ placement: 'search', locationId: CITY_B })).units;
    expect(inA?.subject).toEqual({ type: 'business', id: LOC_A });
    expect(inA?.trackingPhone).toBe(number.number);
    expect(inB?.subject).toEqual({ type: 'business', id: LOC_B });
    expect(inB?.trackingPhone).toBeUndefined();
  });

  it('forwards a call to the listing’s own phone and counts it once, on the campaign’s day', async () => {
    const h = harness();
    const number = await h.calls.provision(BRAND, LOC_A);
    const incoming: TelephonyEvent = {
      type: 'incoming',
      callRef: 'CA-1',
      from: '+447700900123',
      to: number.number,
    };
    const answered = heard(await h.calls.handle(h.telephony, incoming));
    expect(answered.actions).toEqual([
      { type: 'dial', number: PHONE_A, timeoutSeconds: 30 },
    ] satisfies CallAction[]);
    await h.calls.handle(h.telephony, incoming);
    await h.calls.handle(h.telephony, {
      type: 'status',
      callRef: 'CA-1',
      ended: true,
      durationSeconds: 95,
    });
    expect(h.store.calls).toEqual([
      expect.objectContaining({
        campaignId: BRAND.id,
        businessId: LOC_A,
        callRef: 'CA-1',
        campaignDay: DAY,
        durationSeconds: 95,
      }),
    ]);
    // The caller's number is in no stored row.
    expect(JSON.stringify(h.store.calls)).not.toContain('+447700900123');
  });

  it('rejects a call to an unknown or released number, or one whose location has left', async () => {
    const h = harness();
    const number = await h.calls.provision(BRAND, LOC_A);
    const call = (to: string, callRef: string) =>
      h.calls.handle(h.telephony, { type: 'incoming', callRef, from: null, to });
    expect(heard(await call('+15550000000', 'CA-x')).actions).toEqual([{ type: 'reject' }]);

    h.state.locations.delete(LOC_A);
    expect(heard(await call(number.number, 'CA-left')).actions).toEqual([{ type: 'reject' }]);
    h.state.locations.set(LOC_A, CITY_A);

    await h.calls.release(ORG, number.id);
    expect(h.telephony.released).toEqual([number.providerRef]);
    expect(heard(await call(number.number, 'CA-gone')).actions).toEqual([{ type: 'reject' }]);
    expect(h.store.calls).toEqual([]);
  });

  it('refuses a location the campaign is not shown at, one with no phone, a second number and the flag off', async () => {
    const h = harness();
    await expect(h.calls.provision(SPOTLIGHT, LOC_B)).rejects.toMatchObject({
      reason: 'location_not_covered',
    });
    await expect(h.calls.provision(BRAND, id(99))).rejects.toMatchObject({
      reason: 'location_not_covered',
    });
    await expect(h.calls.provision(BRAND, LOC_B)).rejects.toMatchObject({
      reason: 'no_location_phone',
    });
    await h.calls.provision(SPOTLIGHT, LOC_A);
    await expect(h.calls.provision(SPOTLIGHT, LOC_A)).rejects.toMatchObject({
      reason: 'tracking_number_exists',
    });
    h.flags.off.add('ads_offline_attribution');
    await expect(h.calls.provision(BRAND, LOC_A)).rejects.toMatchObject({
      reason: 'attribution_unavailable',
    });
    await expect(h.calls.release(OTHER_ORG, h.store.numbers[0]!.id)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('releases the numbers of campaigns that have ended, and only those', async () => {
    const h = harness();
    const brand = await h.calls.provision(BRAND, LOC_A);
    const spotlight = await h.calls.provision(SPOTLIGHT, LOC_A);
    h.state.campaigns[1] = { ...SPOTLIGHT, status: 'completed' };
    expect(await h.calls.releaseEnded()).toBe(1);
    expect(h.telephony.released).toEqual([spotlight.providerRef]);
    expect((await h.store.findNumber(brand.id))?.releasedAt).toBeNull();
    await expect(
      h.calls.provision({ ...SPOTLIGHT, status: 'completed' }, LOC_A),
    ).rejects.toMatchObject({ reason: 'invalid_transition' });
  });

  it('stops a number the provider refuses to take back, and asks it again in the sweep (q1011)', async () => {
    const h = harness();
    const number = await h.calls.provision(BRAND, LOC_A);
    h.telephony.failReleasing.add(number.providerRef);

    const released = await h.calls.release(ORG, number.id);
    expect(released.releasedAt).not.toBeNull();
    expect(h.telephony.released).toEqual([]);
    const call = await h.calls.handle(h.telephony, {
      type: 'incoming',
      callRef: 'CA-after',
      from: null,
      to: number.number,
    });
    expect(heard(call).actions).toEqual([{ type: 'reject' }]);
    // A second release is the row as it stands, and asks the provider nothing.
    expect((await h.calls.release(ORG, number.id)).releasedAt).toEqual(released.releasedAt);

    expect(await h.calls.releaseEnded()).toBe(0);
    expect(h.store.providerReleased.has(number.id)).toBe(false);
    h.telephony.failReleasing.clear();
    expect(await h.calls.releaseEnded()).toBe(0);
    expect(h.telephony.released).toEqual([number.providerRef]);
    expect(h.store.providerReleased.has(number.id)).toBe(true);
    await h.calls.releaseEnded();
    expect(h.telephony.released).toEqual([number.providerRef]);
  });

  it('answers only a request the provider signed, at the tracking path', async () => {
    const h = harness();
    const number = await h.calls.provision(BRAND, LOC_A);
    const signed = Object.assign(new FakeTelephony(), {
      verify: (
        url: string,
        _params: Readonly<Record<string, string>>,
        headers: Readonly<Record<string, string | string[] | undefined>>,
      ): boolean => headers['x-fake-signature'] === `signed:${url}`,
      parse: (): TelephonyEvent => ({
        type: 'incoming',
        callRef: 'CA-web',
        from: null,
        to: number.number,
      }),
    });
    const controller = new CallTrackingWebhookController(
      { byName: (name: string) => (name === 'fake' ? signed : undefined) } as never,
      h.calls,
    );
    const url = 'https://api.jeiger.test/api/v1/webhooks/voice/fake/tracking/incoming';
    const body = { CallSid: 'CA-web', To: number.number };
    await expect(
      controller.tracking('fake', 'incoming', { body }, { 'x-fake-signature': 'nope' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.store.calls).toEqual([]);
    const rendered = await controller.tracking(
      'fake',
      'incoming',
      { body, originalUrl: '/api/v1/webhooks/voice/fake/tracking/incoming' },
      { 'x-fake-signature': `signed:${url}` },
    );
    expect(JSON.parse(rendered)).toMatchObject({ actions: [{ type: 'dial' }] });
    expect(h.store.calls).toHaveLength(1);
    await expect(
      controller.tracking('fake', 'turn', { body }, { 'x-fake-signature': `signed:${url}` }),
    ).rejects.toMatchObject({ status: 404 });
  });
});
