/**
 * Reading the CMS (P90 · `CMS-1`; ADR-116) — every surface's half.
 *
 * Only **live** bodies are read here (`published_json`), plus a legal
 * document's older revisions, which stay readable so somebody can see the
 * text they accepted. A draft is never visible outside the console.
 *
 * ## Language
 *
 * A reader asks for a locale and gets, in order: that locale; the
 * **region's** `locale.default_language`; the **platform's**. A publish
 * refuses a draft without the platform's default, so the third always
 * answers — the second is there so a Spanish-speaking market that set `es`
 * as its default gets Spanish before English. The content catalogues' rule
 * (`cmsLocalized`, one level), asked twice.
 *
 * ## Who is looking
 *
 * Pages, legal documents, SEO and the home page's bands are the same for
 * everybody, which is what lets `apps/web` cache them. A menu and an
 * announcement carry `CmsVisibility` rules and are filtered **per viewer**
 * here, from facts the server establishes (`CmsViewer`); the plans and flags
 * are resolved only when some rule asks for them.
 */

import { Injectable } from '@nestjs/common';
import {
  LEGAL_DOCUMENT_KINDS,
  cmsLinkIsExternal,
  cmsLocalized,
  cmsScheduledNow,
  cmsVisibilityNeeds,
  cmsVisibleTo,
  legalNeedsAcceptance,
  type CmsAnnouncementBody,
  type CmsAnnouncementList,
  type CmsNavMenu,
  type CmsNavMenuBody,
  type CmsNavNode,
  type CmsNavigationView,
  type CmsPageBody,
  type CmsPageKind,
  type CmsPageList,
  type CmsPageView,
  type CmsSeoBody,
  type CmsSeoView,
  type CmsViewer,
  type CmsVisibility,
  type LegalDocumentBody,
  type LegalDocumentKind,
  type LegalDocumentView,
  type MyLegalStatus,
} from '@jeiger/contracts';

import { ConfigStore } from '../config/config-store.service.js';
import { cmsNotFound } from './cms-errors.js';
import { CmsStore } from './cms.store.js';
import type { CmsDocumentRow, CmsRevisionRow } from './entities/cms.entities.js';

/** Where a reader is and what it asked for. */
export interface CmsReadContext {
  readonly locale?: string | undefined;
  /** The request's country (the edge's header), when it had one. */
  readonly country?: string | undefined;
}

/**
 * How the service learns the facts a rule needs. Supplied by the controller,
 * which alone holds the request; called at most once each, and only when a
 * rule asks.
 */
export interface CmsViewerSource {
  readonly base: CmsViewer;
  planIds(): Promise<readonly string[]>;
  flagsOn(): Promise<ReadonlySet<string>>;
}

@Injectable()
export class CmsReadService {
  constructor(
    private readonly store: CmsStore,
    private readonly config: ConfigStore,
  ) {}

  /* ------------------------------------------------------------------ pages */

  async pages(kind: CmsPageKind | undefined, context: CmsReadContext): Promise<CmsPageList> {
    const [rows, locales] = await Promise.all([this.store.live('page'), this.fallbacks(context)]);
    const items = rows.flatMap((row) => {
      const body = row.publishedJson as CmsPageBody;
      if (kind !== undefined && body.kind !== kind) return [];
      const entry = localized(body.locales, context.locale, locales);
      if (entry === null) return [];
      return [
        {
          slug: row.key,
          kind: body.kind,
          locale: entry.locale,
          title: entry.value.title,
          summary: entry.value.summary,
          publishedAt: publishedAtOf(row),
        },
      ];
    });
    return { items };
  }

  async page(slug: string, context: CmsReadContext): Promise<CmsPageView> {
    const row = await this.liveOrThrow('page', slug, 'page');
    const body = row.publishedJson as CmsPageBody;
    const entry = localized(body.locales, context.locale, await this.fallbacks(context));
    if (entry === null) throw cmsNotFound('page');
    return {
      slug: row.key,
      kind: body.kind,
      locale: entry.locale,
      title: entry.value.title,
      summary: entry.value.summary,
      blocks: entry.value.blocks,
      seo: entry.value.seo,
      ogMediaId: body.ogMediaId,
      noindex: body.noindex,
      version: row.publishedVersion ?? 1,
      publishedAt: publishedAtOf(row),
    };
  }

  /* ------------------------------------------------------------------ legal */

  async legal(kind: LegalDocumentKind, context: CmsReadContext): Promise<LegalDocumentView> {
    const row = await this.liveOrThrow('legal', kind, 'legal document');
    const revision = await this.store.revision(row.id, row.publishedVersion ?? 0);
    if (revision === undefined) throw cmsNotFound('legal document');
    return this.legalView(kind, revision, false, context);
  }

  /** Any published version, current or not — the text somebody accepted. */
  async legalVersion(
    kind: LegalDocumentKind,
    version: number,
    context: CmsReadContext,
  ): Promise<LegalDocumentView> {
    const row = await this.store.findByKey('legal', kind);
    if (row === undefined) throw cmsNotFound('legal document');
    const revision = await this.store.revision(row.id, version);
    if (revision === undefined) throw cmsNotFound('version');
    const superseded = row.publishedVersion === null || version < row.publishedVersion;
    return this.legalView(kind, revision, superseded, context);
  }

  /** Where this account stands on each legal document. */
  async myLegal(userId: string): Promise<MyLegalStatus> {
    const [rows, acceptances] = await Promise.all([
      this.store.live('legal'),
      this.store.acceptancesOf(userId),
    ]);
    const required = await this.store.requiredVersions(rows.map((row) => row.id));
    const byKind = new Map(rows.map((row) => [row.key, row]));

    return {
      documents: LEGAL_DOCUMENT_KINDS.map((kind) => {
        const row = byKind.get(kind);
        const accepted = acceptances.filter((acceptance) => acceptance.kind === kind);
        const newest = accepted.at(-1);
        const requiredVersion = row === undefined ? null : (required.get(row.id) ?? null);
        return {
          kind,
          currentVersion: row?.publishedVersion ?? null,
          requiredVersion,
          acceptedVersion: newest?.version ?? null,
          acceptedAt: newest?.acceptedAt.toISOString() ?? null,
          needsAcceptance:
            row !== undefined &&
            legalNeedsAcceptance(
              requiredVersion,
              accepted.map((acceptance) => acceptance.version),
            ),
        };
      }),
    };
  }

  /* ------------------------------------------------------------- navigation */

  async navigation(
    menu: CmsNavMenu,
    viewer: CmsViewerSource,
    context: CmsReadContext,
  ): Promise<CmsNavigationView> {
    const row = await this.store.findByKey('nav_menu', menu);
    if (row?.status !== 'published') return { menu, version: null, items: [] };

    const body = row.publishedJson as CmsNavMenuBody;
    const [resolved, locales] = await Promise.all([
      resolveViewer(
        viewer,
        body.items.map((item) => item.visibility),
      ),
      this.fallbacks(context),
    ]);

    const visible = body.items.filter((item) => cmsVisibleTo(item.visibility, resolved));
    const nodeOf = (item: CmsNavMenuBody['items'][number]): Omit<CmsNavNode, 'children'> | null => {
      const label = localized(item.labels, context.locale, locales);
      if (label === null) return null;
      return {
        id: item.id,
        label: label.value,
        href: item.href,
        external: cmsLinkIsExternal(item.href),
        icon: item.icon,
      };
    };

    // A child whose parent is hidden is hidden with it: a submenu entry with
    // nowhere to hang would otherwise surface at the top level.
    const items = visible.flatMap((item) => {
      if (item.parentId !== null) return [];
      const node = nodeOf(item);
      if (node === null) return [];
      const children = visible.flatMap((child) => {
        if (child.parentId !== item.id) return [];
        const leaf = nodeOf(child);
        return leaf === null ? [] : [{ ...leaf, children: [] }];
      });
      return [{ ...node, children }];
    });

    return { menu, version: row.publishedVersion, items };
  }

  /* ---------------------------------------------------------- announcements */

  async announcements(
    viewer: CmsViewerSource,
    context: CmsReadContext,
    now: Date = new Date(),
  ): Promise<CmsAnnouncementList> {
    const rows = await this.store.live('announcement');
    const current = rows.filter((row) =>
      cmsScheduledNow(row.publishedJson as CmsAnnouncementBody, now),
    );
    if (current.length === 0) return { items: [] };

    const [resolved, locales] = await Promise.all([
      resolveViewer(
        viewer,
        current.map((row) => (row.publishedJson as CmsAnnouncementBody).visibility),
      ),
      this.fallbacks(context),
    ]);

    const items = current.flatMap((row) => {
      const body = row.publishedJson as CmsAnnouncementBody;
      if (!cmsVisibleTo(body.visibility, resolved)) return [];
      const entry = localized(body.locales, context.locale, locales);
      if (entry === null) return [];
      return [
        {
          key: row.key,
          version: row.publishedVersion ?? 1,
          tone: body.tone,
          locale: entry.locale,
          title: entry.value.title,
          body: entry.value.body,
          ctaLabel: entry.value.ctaLabel,
          href: body.href,
          external: body.href !== null && cmsLinkIsExternal(body.href),
          dismissible: body.dismissible,
          endsAt: body.endsAt,
        },
      ];
    });
    return { items };
  }

  /* -------------------------------------------------------------------- SEO */

  async seo(path: string, context: CmsReadContext): Promise<CmsSeoView> {
    const row = await this.liveOrThrow('seo', path, 'SEO entry');
    const body = row.publishedJson as CmsSeoBody;
    const entry = localized(body.locales, context.locale, await this.fallbacks(context));
    if (entry === null) throw cmsNotFound('SEO entry');
    return {
      path: row.key,
      locale: entry.locale,
      title: entry.value.title,
      description: entry.value.description,
      ogMediaId: body.ogMediaId,
      noindex: body.noindex,
    };
  }

  /* ---------------------------------------------------------------- helpers */

  /** The region's default language, then the platform's. */
  async fallbacks(context: CmsReadContext): Promise<readonly string[]> {
    const [regional, global] = await Promise.all([
      this.config.get('locale.default_language', { region: context.country }),
      this.config.get('locale.default_language'),
    ]);
    return regional === global ? [global] : [regional, global];
  }

  private async liveOrThrow(
    type: CmsDocumentRow['type'],
    key: string,
    what: string,
  ): Promise<CmsDocumentRow> {
    const row = await this.store.findByKey(type, key);
    if (row?.status !== 'published') throw cmsNotFound(what);
    return row;
  }

  private async legalView(
    kind: LegalDocumentKind,
    revision: CmsRevisionRow,
    superseded: boolean,
    context: CmsReadContext,
  ): Promise<LegalDocumentView> {
    const body = revision.bodyJson as LegalDocumentBody;
    const entry = localized(body.locales, context.locale, await this.fallbacks(context));
    if (entry === null) throw cmsNotFound('legal document');
    return {
      kind,
      version: revision.version,
      requiresAcceptance: revision.requiresAcceptance,
      locale: entry.locale,
      title: entry.value.title,
      blocks: entry.value.blocks,
      seo: entry.value.seo,
      changeSummary: entry.value.changeSummary,
      publishedAt: revision.publishedAt.toISOString(),
      superseded,
    };
  }
}

/** The requested locale, then each fallback in turn. */
export function localized<T>(
  entries: Readonly<Record<string, T>>,
  requested: string | undefined,
  fallbacks: readonly string[],
): { readonly locale: string; readonly value: T } | null {
  for (const [index, fallback] of fallbacks.entries()) {
    const entry = cmsLocalized(entries, index === 0 ? requested : undefined, fallback);
    if (entry !== null) return entry;
  }
  return null;
}

/** Resolve the facts the rules need, and only those. */
async function resolveViewer(
  source: CmsViewerSource,
  rules: readonly CmsVisibility[],
): Promise<CmsViewer> {
  const needs = cmsVisibilityNeeds(rules);
  const [planIds, flagsOn] = await Promise.all([
    needs.plans && source.base.signedIn ? source.planIds() : Promise.resolve(undefined),
    needs.flags ? source.flagsOn() : Promise.resolve(undefined),
  ]);
  return {
    ...source.base,
    ...(planIds === undefined ? {} : { planIds }),
    ...(flagsOn === undefined ? {} : { flagsOn }),
  };
}

function publishedAtOf(row: CmsDocumentRow): string {
  return (row.publishedAt ?? row.updatedAt).toISOString();
}
