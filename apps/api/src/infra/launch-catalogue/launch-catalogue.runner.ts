/* oxlint-disable no-await-in-loop -- every step names rows the previous one
   created, and a run that stops part-way must stop at a known merchant. */
/**
 * Writes the launch catalogue through the modules' own services, and closes it.
 *
 * TASK-117a. `scripts/launch-catalogue.ts` builds `AppModule` and hands this the
 * real services; the unit tests hand it fakes. Each dependency is a `Pick` of the
 * real class, so a signature change there fails the typecheck here.
 *
 * ## Through the services, never SQL
 *
 * Every row is written by the code that owns it, so search, media, audit and
 * events are what a real merchant's would be: `UserStore` encrypts the address,
 * `MediaService.ingest` sniffs, re-encodes, strips metadata, moderates and
 * publishes, `BusinessService` and `ProductService` emit the `*.updated` events
 * the live indexer consumes, and `RbacService.grant` writes `admin_audit`.
 *
 * ## Re-runnable, and never touches a listing it did not make
 *
 * Every step looks before it writes: a country by code, a category by slug under
 * its parent, an owner by address, a listing by slug, a product by name, a photo
 * by whether the row already has one. A listing found by slug that is **not**
 * owned by this catalogue's account is refused, so a real business that took
 * the slug first is never edited.
 *
 * ## Closing is what any business that stopped trading gets
 *
 * An approved permanent closure (the hours engine then reads the listing as shut,
 * its page says so, search and the masonry drop it) and every product
 * `discontinued`. Nothing is deleted; no row anywhere is left pointing at
 * something that has gone.
 */

import { copyFile, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  BusinessWriteSchema,
  CategoryCreateSchema,
  LocationInputSchema,
  type CategoryKind,
  type WeeklyHours,
} from '@jeiger/contracts';

import {
  BusinessRejectedError,
  type BusinessService,
} from '../../modules/business/listing/business.service.js';
import type { HoursService } from '../../modules/business/hours/hours.service.js';
import type { ProductService } from '../../modules/business/products/product.service.js';
import type { RbacService } from '../../modules/config/rbac/rbac.service.js';
import type { MediaLookupPort } from '../../modules/content/media/media-lookup.port.js';
import type { MediaService } from '../../modules/content/media/media.service.js';
import type { LocationService } from '../../modules/geo/locations/location.service.js';
import type { Principal } from '../../modules/identity/identity.types.js';
import type { UserStore } from '../../modules/identity/user-store.service.js';
import type { SuppressionService } from '../../modules/notification/suppression.service.js';
import type { CategoryService } from '../../modules/taxonomy/categories/category.service.js';
import {
  LAUNCH_CATEGORIES,
  LAUNCH_CITY,
  LAUNCH_MERCHANTS,
  MERCHANT_PHOTOS,
  merchantPhotoPath,
  productPhotoPath,
  type LaunchCategoryKey,
  type LaunchMerchant,
} from './launch-catalogue.data.js';
import type { FoundPhoto } from './launch-catalogue.photos.js';

export interface LaunchCatalogueDeps {
  readonly locations: Pick<LocationService, 'list' | 'create'>;
  readonly categories: Pick<CategoryService, 'list' | 'create'>;
  readonly users: Pick<UserStore, 'findByEmail' | 'create'>;
  readonly suppression: Pick<SuppressionService, 'suppress'>;
  readonly rbac: Pick<RbacService, 'grantsOf' | 'grant'>;
  readonly businesses: Pick<BusinessService, 'getByIdOrSlug' | 'create'>;
  readonly hours: Pick<
    HoursService,
    'setWeeklyHours' | 'setTimezone' | 'closures' | 'requestClosure' | 'decideClosure'
  >;
  readonly products: Pick<ProductService, 'list' | 'create' | 'update' | 'setStatus'>;
  readonly media: Pick<MediaService, 'ingest' | 'requireManageable'>;
  readonly mediaLookup: Pick<MediaLookupPort, 'countFor'>;
}

/** Thrown for anything that must stop the run with a sentence, not a stack. */
export class LaunchCatalogueRefusedError extends Error {}

/**
 * The owners' addresses: a subdomain of ours with no mailbox.
 *
 * Every one is also put on the suppression list, so no notice is ever sent to
 * it and nothing bounces against the domain's sending reputation.
 */
export function ownerEmailOf(merchant: Pick<LaunchMerchant, 'slug'>): string {
  return `${merchant.slug}@launch-catalogue.jeiger.com`;
}

/** ISO weekdays (1 = Monday … 7 = Sunday) to the hours engine's `"0"` = Sunday keys. */
export function weeklyHoursOf(merchant: Pick<LaunchMerchant, 'hours'>): WeeklyHours {
  const week: Record<string, { opens: string; closes: string }[]> = {};
  for (const opening of merchant.hours) {
    for (const day of opening.days) {
      const key = String(day % 7);
      (week[key] ??= []).push({ opens: opening.opens, closes: opening.closes });
    }
  }
  return week as WeeklyHours;
}

export interface LaunchCatalogueLog {
  (line: string): void;
}

export class LaunchCatalogueRunner {
  constructor(
    private readonly deps: LaunchCatalogueDeps,
    private readonly log: LaunchCatalogueLog,
  ) {}

  /**
   * Create (or complete) the catalogue.
   *
   * @param photos `checkPhotos(folder).found`, already checked; the run refuses
   *   before writing anything when one is missing.
   * @param actorEmail the operator's own account. Recorded on every audited
   *   write that is not the merchant's own act.
   * @returns photos the moderation pipeline did not approve and publish; their
   *   products are left inactive, because the masonry drops a card without a
   *   public picture anyway.
   */
  async seed(
    photos: readonly FoundPhoto[],
    actorEmail: string,
    merchants: readonly LaunchMerchant[] = LAUNCH_MERCHANTS,
  ): Promise<string[]> {
    const byPath = new Map(photos.map((photo) => [photo.path, photo]));
    for (const merchant of merchants) {
      for (const path of [
        ...MERCHANT_PHOTOS.map((photo) => merchantPhotoPath(merchant, photo)),
        ...merchant.products.map((product) => productPhotoPath(merchant, product)),
      ]) {
        if (!byPath.has(path)) {
          throw new LaunchCatalogueRefusedError(`Photo ${path} is missing; nothing was written.`);
        }
      }
    }

    const actor = await this.actor(actorEmail);
    const cityId = await this.city(actor);
    const categoryIds = {
      business: await this.categoryTree('business', actor),
      product: await this.categoryTree('product', actor),
    };

    const unpublished: string[] = [];
    for (const merchant of merchants) {
      const owner = await this.owner(merchant);
      const business = await this.listing(merchant, owner, cityId, categoryIds.business);
      await this.grantOwner(owner, business.id, actor);
      await this.deps.hours.setTimezone(business.id, LAUNCH_CITY.timezone, owner);
      await this.deps.hours.setWeeklyHours(business.id, weeklyHoursOf(merchant), owner);

      const principal = principalOf(owner);
      const already = await this.deps.mediaLookup.countFor('business', business.id, 'image');
      for (const [index, photo] of MERCHANT_PHOTOS.entries()) {
        if (index < already) continue;
        const path = merchantPhotoPath(merchant, photo);
        const row = await this.ingest(principal, 'business', business.id, byPath.get(path));
        if (!(row.status === 'approved' && row.published)) unpublished.push(path);
      }

      const existing = await this.deps.products.list({
        businessId: business.id,
        limit: 100,
        offset: 0,
      });
      const categoryId = categoryIds.product.get(merchant.subcategory) ?? '';
      for (const item of merchant.products) {
        let product =
          existing.items.find((row) => row.name === item.name) ??
          (await this.deps.products.create(
            business.id,
            {
              name: item.name,
              description: item.description,
              priceMinor: item.priceMinor,
              currency: LAUNCH_CITY.currency,
              categoryId,
              tags: [],
              images: [],
              stockStatus: 'in_stock',
              url: null,
            },
            owner,
          ));

        const path = productPhotoPath(merchant, item);
        const [imageId] = product.images;
        let photo;
        if (imageId === undefined) {
          photo = await this.ingest(principal, 'product', product.id, byPath.get(path));
          product = await this.deps.products.update(product.id, { images: [photo.id] }, owner);
        } else {
          // A re-run asks again: a photo moderation held on the first run is
          // still held unless a moderator has since approved it.
          photo = await this.deps.media.requireManageable(principal, imageId);
        }
        if (!(photo.status === 'approved' && photo.published)) {
          unpublished.push(path);
          continue;
        }
        if (product.status !== 'active') {
          await this.deps.products.setStatus(product.id, 'active', owner);
        }
      }
      this.log(`seeded ${merchant.name}`);
    }
    return unpublished;
  }

  /**
   * Close every listing for good, from `closesOn` (`YYYY-MM-DD`, New York time).
   *
   * The merchant asks and the operator approves, the two acts the dashboard and
   * the console would record. A listing already closed is left as it is.
   */
  async close(closesOn: string, actorEmail: string): Promise<void> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(closesOn)) {
      throw new LaunchCatalogueRefusedError(`"${closesOn}" is not a YYYY-MM-DD date.`);
    }
    const actor = await this.actor(actorEmail);

    for (const merchant of LAUNCH_MERCHANTS) {
      const owner = await this.deps.users.findByEmail(ownerEmailOf(merchant));
      if (owner === null) {
        this.log(`skipped ${merchant.name}: never seeded`);
        continue;
      }
      const business = await this.ours(merchant, owner.id);
      if (business === null) {
        this.log(`skipped ${merchant.name}: never seeded`);
        continue;
      }

      const closures = await this.deps.hours.closures(business.id);
      const permanent = closures.filter((row) => row.kind === 'permanent');
      if (!permanent.some((row) => row.status === 'approved')) {
        const asked =
          permanent.find((row) => row.status === 'requested') ??
          (await this.deps.hours.requestClosure(
            business.id,
            { kind: 'permanent', startsOn: closesOn, endsOn: null, reason: 'Closed permanently' },
            owner.id,
          ));
        await this.deps.hours.decideClosure(asked.id, 'approved', actor);
      }

      const products = await this.deps.products.list({
        businessId: business.id,
        limit: 100,
        offset: 0,
      });
      for (const product of products.items) {
        if (product.stockStatus !== 'discontinued') {
          await this.deps.products.update(product.id, { stockStatus: 'discontinued' }, owner.id);
        }
      }
      this.log(`closed ${merchant.name} from ${closesOn}`);
    }
  }

  /* ----------------------------------------------------------------- steps */

  private async actor(email: string): Promise<string> {
    const user = await this.deps.users.findByEmail(email);
    if (user === null || user.status !== 'active') {
      throw new LaunchCatalogueRefusedError(`No active account for ${email}; nothing was written.`);
    }
    return user.id;
  }

  private async city(actor: string): Promise<string> {
    const countries = await this.deps.locations.list({
      kind: 'country',
      parentId: null,
      limit: 500,
      offset: 0,
    });
    const country =
      countries.items.find((row) => row.code === LAUNCH_CITY.country) ??
      (await this.deps.locations.create(
        LocationInputSchema.parse({
          kind: 'country',
          name: 'United States',
          slug: 'united-states',
          code: LAUNCH_CITY.country,
          currency: LAUNCH_CITY.currency,
          language: 'en',
        }),
        actor,
      ));

    const cities = await this.deps.locations.list({
      kind: 'city',
      parentId: country.id,
      query: LAUNCH_CITY.name,
      limit: 50,
      offset: 0,
    });
    const city =
      cities.items.find((row) => row.slug === 'new-york') ??
      (await this.deps.locations.create(
        LocationInputSchema.parse({
          kind: 'city',
          parentId: country.id,
          name: LAUNCH_CITY.name,
          slug: 'new-york',
          centroid: LAUNCH_CITY.point,
          timezone: LAUNCH_CITY.timezone,
          currency: LAUNCH_CITY.currency,
          language: 'en',
        }),
        actor,
      ));
    return city.id;
  }

  /** One kind's five trees; answers subcategory key → id. */
  private async categoryTree(kind: CategoryKind, actor: string): Promise<Map<string, string>> {
    const ids = new Map<string, string>();
    const roots = await this.deps.categories.list({ kind, parentId: null });
    for (const [slug, tree] of Object.entries(LAUNCH_CATEGORIES) as [
      LaunchCategoryKey,
      (typeof LAUNCH_CATEGORIES)[LaunchCategoryKey],
    ][]) {
      const root =
        roots.find((row) => row.slug === slug) ??
        (await this.deps.categories.create(
          CategoryCreateSchema.parse({ kind, name: tree.name, slug }),
          actor,
        ));
      const children = await this.deps.categories.list({ parentId: root.id });
      for (const [childSlug, name] of Object.entries(tree.subcategories)) {
        const child =
          children.find((row) => row.slug === childSlug) ??
          (await this.deps.categories.create(
            CategoryCreateSchema.parse({ parentId: root.id, name, slug: childSlug }),
            actor,
          ));
        ids.set(childSlug, child.id);
      }
    }
    return ids;
  }

  private async owner(merchant: LaunchMerchant): Promise<string> {
    const email = ownerEmailOf(merchant);
    // Before the account exists, so not even a welcome notice can go out.
    await this.deps.suppression.suppress({ channel: 'email', address: email, reason: 'manual' });
    const found = await this.deps.users.findByEmail(email);
    if (found !== null) return found.id;
    // No credential row: nobody can sign in as a launch catalogue owner.
    const created = await this.deps.users.create({
      email,
      displayName: merchant.name,
      country: LAUNCH_CITY.country,
      locale: 'en-US',
      userType: 'business',
      emailVerified: true,
    });
    return created.id;
  }

  /** The listing this catalogue owns under the merchant's slug, or `null`. */
  private async ours(
    merchant: LaunchMerchant,
    ownerId: string,
  ): Promise<Awaited<ReturnType<BusinessService['getByIdOrSlug']>> | null> {
    let row: Awaited<ReturnType<BusinessService['getByIdOrSlug']>>;
    try {
      row = await this.deps.businesses.getByIdOrSlug(merchant.slug);
    } catch (error) {
      if (error instanceof BusinessRejectedError && error.reason === 'not_found') return null;
      throw error;
    }
    if (row.ownerUserId !== ownerId) {
      throw new LaunchCatalogueRefusedError(
        `The listing /biz/${merchant.slug} belongs to somebody else; it was not touched. ` +
          'Rename the merchant in launch-catalogue.data.ts and photo-prompts.md.',
      );
    }
    return row;
  }

  private async listing(
    merchant: LaunchMerchant,
    ownerId: string,
    cityId: string,
    categoryIds: ReadonlyMap<string, string>,
  ): Promise<{ readonly id: string }> {
    const found = await this.ours(merchant, ownerId);
    if (found !== null) return found;

    const write = BusinessWriteSchema.parse({
      description: merchant.description,
      address: {
        line1: merchant.neighbourhood,
        locality: merchant.borough,
        region: 'NY',
        country: LAUNCH_CITY.country,
      },
      coordinates: merchant.point,
      locationId: cityId,
    });
    const created = await this.deps.businesses.create(
      {
        ...write,
        name: merchant.name,
        categoryIds: [categoryIds.get(merchant.subcategory) ?? ''],
        ownerUserId: ownerId,
        status: 'published',
      },
      ownerId,
    );
    if (created.slug !== merchant.slug) {
      throw new LaunchCatalogueRefusedError(
        `${merchant.name} was created as /biz/${created.slug}, not /biz/${merchant.slug}; ` +
          'another listing holds that slug. Stop and rename the merchant.',
      );
    }
    return created;
  }

  private async grantOwner(ownerId: string, businessId: string, actor: string): Promise<void> {
    const grants = await this.deps.rbac.grantsOf(ownerId);
    if (grants.some((grant) => grant.role === 'business.owner' && grant.scopeId === businessId)) {
      return;
    }
    await this.deps.rbac.grant(
      { userId: ownerId, role: 'business.owner', scopeId: businessId },
      actor,
    );
  }

  /** `ingest` deletes the file it is given, so it gets a copy. */
  private async ingest(
    principal: Principal,
    ownerType: 'business' | 'product',
    ownerId: string,
    photo: FoundPhoto | undefined,
  ): Promise<Awaited<ReturnType<MediaService['ingest']>>> {
    if (photo === undefined) throw new LaunchCatalogueRefusedError('A checked photo went missing.');
    const folder = await mkdtemp(join(tmpdir(), 'launch-catalogue-'));
    try {
      const copy = join(folder, 'upload');
      await copyFile(photo.file, copy);
      const { size } = await stat(copy);
      return await this.deps.media.ingest(principal, { ownerType, ownerId }, { path: copy, size });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }
}

/** The merchant, as the upload pipeline asks: its only use of a principal is the id. */
function principalOf(userId: string): Principal {
  return {
    id: userId,
    userType: 'business',
    status: 'active',
    emailVerified: true,
    phoneVerified: false,
    sessionId: 'launch-catalogue',
    roles: [],
    impersonatedBy: null,
  };
}
