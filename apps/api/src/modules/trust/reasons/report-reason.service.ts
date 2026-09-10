/**
 * `report_reasons`, per entity type — feature map §31 row 1's "Report-reason
 * CMS" and §35's "report reasons — content catalogs".
 *
 * **There is no table here, and that is the point.** P16 shipped
 * `report_reasons` as one of twelve `CONTENT_CATALOGS`, wrote that "nothing
 * consumes it until P25 builds the report intake on top", and left `metadata`
 * deliberately loose because "the consuming module (P25 for reasons) is the one
 * that knows the shape". This service is that consumer: it reads through
 * `CatalogService` — `TaxonomyModule` is `@Global()` and exports it — and gives
 * the metadata its shape (`ReportReasonMetadataSchema`).
 *
 * A second `report_reasons` table in `modules/trust` would be a second CMS, a
 * second console section and a second localisation story for one list.
 *
 * ## Three rules the intake asks this service about
 *
 * 1. **Is this reason usable for this entity type?** A reason whose metadata
 *    lists `['review']` cannot be used to report a person. An empty list means
 *    every type, so an administrator writing their first reason need not
 *    enumerate seventeen.
 *
 * 2. **Does it need a note?** Two sources, and *either* one requiring it
 *    requires it: the reason's own `requiresNote`, and
 *    `social.report_note_required_for` — the config row P24 created when there
 *    was no catalogue to hang the fact on, and which is still what governs the
 *    `POST /blocks/reports` path. Honouring both is what keeps the two intakes
 *    from disagreeing about the same reason.
 *
 * 3. **What priority and queue does it open at?** Read by `routeCase`.
 *
 * ## An empty catalogue does not refuse reports
 *
 * The catalogue ships empty and an administrator may never write a row. A
 * reason that is not catalogued is therefore **accepted** — stored as the
 * string the client sent, routed by its entity type, and given no metadata.
 * The alternative is a platform where nobody can report anything until somebody
 * writes a CMS entry, which is the same failure `media_reports.reason` avoided
 * by not making the column a foreign key. What an unknown reason cannot do is
 * *narrow* anything: it never restricts an entity type and never demands a
 * note it has no way to describe.
 *
 * Once at least one reason exists **for a given entity type**, unknown reasons
 * for that type are refused. That is the line: a deployment that has curated
 * its list should not silently accept `reason: "asdf"`, and a deployment that
 * has not curated one should not be broken.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  ReportReasonMetadataSchema,
  type CaseEntityType,
  type ReportReason,
  type ReportReasonMetadata,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { CatalogService } from '../../taxonomy/catalogs/catalog.service.js';

/** A reason with everything the intake and the router need. */
export interface ResolvedReason {
  readonly key: string;
  readonly label: string;
  readonly description: string | null;
  readonly position: number;
  readonly metadata: ReportReasonMetadata;
}

/** Metadata for a reason nobody catalogued: usable everywhere, demanding nothing. */
const UNCATALOGUED: ReportReasonMetadata = Object.freeze({
  entityTypes: [],
  requiresNote: false,
});

@Injectable()
export class ReportReasonService {
  private readonly logger = new Logger(ReportReasonService.name);

  constructor(
    private readonly catalog: CatalogService,
    private readonly config: ConfigStore,
  ) {}

  /**
   * The reasons an administrator has published for one entity type.
   *
   * `locale` is passed through to `CatalogService.items`, which falls back to
   * `notification.default_locale` the way the notification renderer does — so a
   * client asking in a language nobody has translated still gets a list rather
   * than nothing.
   */
  async forEntityType(entityType: CaseEntityType, locale?: string): Promise<ReportReason[]> {
    const resolved = await this.resolveAll(locale);
    const noteRequired = await this.noteRequiredKeys();

    return resolved
      .filter((reason) => appliesTo(reason.metadata, entityType))
      .toSorted((a, b) => a.position - b.position || a.key.localeCompare(b.key))
      .map((reason) => ({
        key: reason.key,
        label: reason.label,
        description: reason.description,
        position: reason.position,
        requiresNote: reason.metadata.requiresNote || noteRequired.has(reason.key),
      }));
  }

  /**
   * Resolve one reason for one entity type, for the intake.
   *
   * @returns the reason when it is catalogued and applies; `'unknown'` when
   * nothing is catalogued for this entity type at all (accepted — see the
   * header); `'not_applicable'` when reasons exist for this type and this one
   * is not among them.
   */
  async resolve(
    entityType: CaseEntityType,
    key: string,
  ): Promise<
    | { readonly outcome: 'ok'; readonly reason: ResolvedReason; readonly requiresNote: boolean }
    | { readonly outcome: 'unknown'; readonly requiresNote: boolean }
    | { readonly outcome: 'not_applicable' }
  > {
    const resolved = await this.resolveAll();
    const applicable = resolved.filter((reason) => appliesTo(reason.metadata, entityType));
    const match = applicable.find((reason) => reason.key === key);

    if (match !== undefined) {
      const noteRequired = await this.noteRequiredKeys();
      return {
        outcome: 'ok',
        reason: match,
        requiresNote: match.metadata.requiresNote || noteRequired.has(key),
      };
    }

    if (applicable.length > 0) return { outcome: 'not_applicable' };

    /*
     * Nothing catalogued for this entity type. The reason is taken at face
     * value — but `social.report_note_required_for` still applies, because that
     * row is how P24's `other` came to need a note and the two intakes must
     * agree about it.
     */
    const noteRequired = await this.noteRequiredKeys();
    return { outcome: 'unknown', requiresNote: noteRequired.has(key) };
  }

  /** Metadata for one key, or the permissive default. Read by `routeCase`. */
  async metadataFor(key: string): Promise<ReportReasonMetadata> {
    const resolved = await this.resolveAll();
    return resolved.find((reason) => reason.key === key)?.metadata ?? UNCATALOGUED;
  }

  /**
   * Every published reason, with its metadata parsed.
   *
   * A row whose `metadata` does not satisfy the schema is **kept with the
   * permissive default** rather than dropped: an administrator who mistypes a
   * field should lose the narrowing they meant to write, not the reason itself
   * — a missing reason is a report nobody can file. The mistake is logged at
   * `warn` with the key, which is what a console shows them.
   */
  private async resolveAll(locale?: string): Promise<ResolvedReason[]> {
    const items = await this.catalog.items('report_reasons', locale);

    return items.map((item) => {
      const parsed = ReportReasonMetadataSchema.safeParse(item.metadata);
      if (!parsed.success) {
        this.logger.warn(
          `report_reasons item "${item.key}" has metadata that does not parse; it applies to every entity type until it is corrected: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`,
        );
      }
      return {
        key: item.key,
        label: item.label,
        description: item.description,
        position: item.position,
        metadata: parsed.success ? parsed.data : UNCATALOGUED,
      };
    });
  }

  /**
   * `social.report_note_required_for`, as a set.
   *
   * A `Set` rather than the array, because the intake asks about one key and
   * the list is administrator-sized rather than bounded.
   */
  private async noteRequiredKeys(): Promise<ReadonlySet<string>> {
    return new Set(await this.config.get('social.report_note_required_for'));
  }
}

function appliesTo(metadata: ReportReasonMetadata, entityType: CaseEntityType): boolean {
  return metadata.entityTypes.length === 0 || metadata.entityTypes.includes(entityType);
}
