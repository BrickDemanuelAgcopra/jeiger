/**
 * The dataset catalogue (TASK-106d · `MON-3`; feature map §39 "Dataset
 * catalog"; ADR-165 §1).
 *
 * A dataset names **one registered source**, the dimensions and measures it
 * selects from it, and its `k`. An administrator writes it as a `draft`,
 * previews what a release would hold (counts only), and publishes it; only a
 * published dataset can be requested or offered, and retiring one stops new
 * requests while every active licence keeps its deliveries until it ends.
 *
 * What can be selected is what the source declares, and a source can declare
 * no identifier (the registry refuses one), so the catalogue cannot hold a
 * dataset with an identifier column — checked again here, at the write, and a
 * third time by the table's CHECK.
 */

import { Injectable } from '@nestjs/common';
import {
  DATASET_SUBJECTS_COLUMN,
  datasetSelectionProblems,
  datasetTransition,
  type AdminDataset,
  type Dataset,
  type DatasetPreview,
  type DatasetSource,
  type DatasetStatus,
  type DatasetTransition,
  type DatasetWrite,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { AuditService } from '../../config/audit.service.js';
import {
  DATA_LICENSING_AUDIT_ACTIONS,
  DATA_LICENSING_AUDIT_ENTITY_TYPES,
} from './data-licensing.constants.js';
import {
  DATASET_KEY_CONSTRAINT,
  DataLicensingStore,
  type DatasetRow,
} from './data-licensing.store.js';
import { DataLicensingRejectedError } from './data-licensing.types.js';
import { DataReleasesService } from './data-releases.service.js';
import { DatasetSourceRegistry } from './dataset-sources.registry.js';

type Page = { readonly after: string | null; readonly limit: number };

@Injectable()
export class DatasetsService {
  constructor(
    private readonly store: DataLicensingStore,
    private readonly registry: DatasetSourceRegistry,
    private readonly releases: DataReleasesService,
    private readonly audit: AuditService,
  ) {}

  sources(): DatasetSource[] {
    return this.registry.sources();
  }

  /** The published catalogue, as a licensee sees it. */
  async catalogue(page: Page): Promise<{ items: Dataset[]; nextAfter: string | null }> {
    const rows = await this.store.datasets({ status: 'published', ...page, limit: page.limit + 1 });
    const items = rows.slice(0, page.limit);
    return {
      items: items.map(datasetView),
      nextAfter: rows.length > page.limit ? (items.at(-1)?.id ?? null) : null,
    };
  }

  /** One published dataset; anything else is the same 404 as none. */
  async published(datasetId: string): Promise<Dataset> {
    const row = await this.store.dataset(datasetId);
    if (row?.status !== 'published') throw notFound();
    return datasetView(row);
  }

  async list(
    filter: { readonly status: DatasetStatus | null } & Page,
  ): Promise<{ items: AdminDataset[]; nextAfter: string | null }> {
    const rows = await this.store.datasets({ ...filter, limit: filter.limit + 1 });
    const items = rows.slice(0, filter.limit);
    return {
      items: items.map(adminDatasetView),
      nextAfter: rows.length > filter.limit ? (items.at(-1)?.id ?? null) : null,
    };
  }

  async get(datasetId: string): Promise<AdminDataset> {
    return adminDatasetView(await this.datasetOr404(datasetId));
  }

  async create(input: DatasetWrite, actorId: string): Promise<AdminDataset> {
    this.fitsItsSource(input);
    const row = await this.uniquely(() =>
      this.store.transaction(async (manager) => {
        const created = await this.store.insertDataset(manager, { ...input, createdBy: actorId });
        await this.record(
          manager,
          actorId,
          DATA_LICENSING_AUDIT_ACTIONS.datasetCreate,
          null,
          created,
        );
        return created;
      }),
    );
    return adminDatasetView(row);
  }

  async update(datasetId: string, input: DatasetWrite, actorId: string): Promise<AdminDataset> {
    this.fitsItsSource(input);
    const row = await this.uniquely(() =>
      this.store.transaction(async (manager) => {
        const before = await this.store.dataset(datasetId, manager, true);
        if (before === null) throw notFound();
        if (before.status !== 'draft') {
          throw new DataLicensingRejectedError(
            'not_published',
            'Only a draft dataset is edited; a published one is what licences were agreed on.',
          );
        }
        const updated = await this.store.updateDataset(manager, datasetId, input);
        await this.record(
          manager,
          actorId,
          DATA_LICENSING_AUDIT_ACTIONS.datasetUpdate,
          before,
          updated,
        );
        return updated;
      }),
    );
    return adminDatasetView(row);
  }

  async transition(
    datasetId: string,
    input: DatasetTransition,
    actorId: string,
  ): Promise<AdminDataset> {
    const row = await this.store.transaction(async (manager) => {
      const before = await this.store.dataset(datasetId, manager, true);
      if (before === null) throw notFound();
      const to = datasetTransition(before.status, input.action);
      if (to === null) {
        throw new DataLicensingRejectedError(
          'invalid_transition',
          `A ${before.status} dataset cannot be ${input.action === 'publish' ? 'published' : 'retired'}.`,
        );
      }
      if (to === 'published') this.fitsItsSource(before);
      const changed = await this.store.setDatasetStatus(manager, datasetId, to);
      await this.record(
        manager,
        actorId,
        DATA_LICENSING_AUDIT_ACTIONS.datasetTransition,
        before,
        changed,
      );
      return changed;
    });
    return adminDatasetView(row);
  }

  async preview(datasetId: string): Promise<DatasetPreview> {
    return this.releases.preview(await this.datasetOr404(datasetId));
  }

  /* ---------------------------------------------------------------- helpers */

  /** The source is registered here and declares every selected column in its role. */
  private fitsItsSource(input: {
    readonly source: string;
    readonly dimensions: readonly string[];
    readonly measures: readonly string[];
  }): void {
    const contributor = this.registry.get(input.source);
    if (contributor === undefined) {
      throw new DataLicensingRejectedError('source_unavailable', 'There is no such source.');
    }
    const problems = datasetSelectionProblems(contributor.source, input);
    if (problems.length > 0) {
      throw new DataLicensingRejectedError('invalid', problems.join('; '));
    }
  }

  private async datasetOr404(datasetId: string): Promise<DatasetRow> {
    const row = await this.store.dataset(datasetId);
    if (row === null) throw notFound();
    return row;
  }

  private async uniquely<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if ((error as { constraint?: unknown }).constraint === DATASET_KEY_CONSTRAINT) {
        throw new DataLicensingRejectedError('duplicate_key', 'That dataset key is taken.');
      }
      throw error;
    }
  }

  private async record(
    manager: EntityManager,
    actorId: string,
    action: string,
    before: DatasetRow | null,
    after: DatasetRow,
  ): Promise<void> {
    await this.audit.record(
      {
        actorId,
        action,
        entityType: DATA_LICENSING_AUDIT_ENTITY_TYPES.dataset,
        entityId: after.id,
        before: before === null ? null : definitionOf(before),
        after: definitionOf(after),
      },
      manager,
    );
  }
}

function notFound(): DataLicensingRejectedError {
  return new DataLicensingRejectedError('not_found', 'No such dataset.');
}

function definitionOf(row: DatasetRow): Record<string, unknown> {
  return {
    key: row.key,
    title: row.title,
    source: row.source,
    dimensions: row.dimensions,
    measures: row.measures,
    k: row.k,
    status: row.status,
  };
}

export function datasetView(row: DatasetRow): Dataset {
  return {
    id: row.id,
    key: row.key,
    title: row.title,
    description: row.description,
    status: row.status,
    columns: [
      ...row.dimensions.map((name) => ({ name, role: 'dimension' as const })),
      { name: DATASET_SUBJECTS_COLUMN, role: 'subjects' as const },
      ...row.measures.map((name) => ({ name, role: 'measure' as const })),
    ],
    k: row.k,
    publishedAt: row.publishedAt?.toISOString() ?? null,
  };
}

export function adminDatasetView(row: DatasetRow): AdminDataset {
  return {
    ...datasetView(row),
    source: row.source,
    dimensions: row.dimensions,
    measures: row.measures,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    retiredAt: row.retiredAt?.toISOString() ?? null,
  };
}
