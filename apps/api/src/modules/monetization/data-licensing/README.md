# `monetization/data-licensing` — datasets, licences and anonymised releases

**PRD areas:** `MON-3` · **Implemented by:** P106d · TASK-106d, TASK-106j · **Source of truth:**
feature map §39 "Data licensing", PDD §13, ADR-165, ADR-168

A business licenses an anonymised dataset. An administrator defines datasets over sources other
modules register, offers terms on a request, and sees every read of what was delivered.
The licence's price is invoiced per delivery period and charged to its payer's saved card
(TASK-106j, ADR-168).

## Shape

| Piece                                | What it owns                                                                                    |
| ------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `DatasetSourceRegistry`              | the sources owners register (`@Global()` via `DataLicensingSourcesModule`); refuses identifiers |
| `DatasetsService`                    | `datasets`: the catalogue, draft → published → retired, the preview (counts only)               |
| `DataLicencesService`                | `data_licences`: request, offer, decline, accept, withdraw, terminate, expiry settled on read   |
| `DataReleasesService`                | `data_releases`, `data_release_downloads`: making a table, delivering a period, the read audit  |
| `DataConsentService`                 | `data_licensing_consents`: a person's own answer and whether a release would count them         |
| `DataLicensingDataRightsContributor` | erasure and export; composed in `api-worker` by `DataLicensingDataRightsModule`                 |
| `DataLicensingStore`                 | every SQL statement but invoicing's                                                             |
| `DataLicenceInvoicesService`         | `data_licence_invoices`: raise per period, charge, reconcile, pay by hand, `past_due` (106j)    |
| `DataLicenceBillingStore`            | invoicing's SQL, and `data_licences.billing_status` / `payer_user_id`                           |
| `DataLicencePaymentListener`         | `data_licence.payment.updated` from commerce's webhook                                          |
| `DataLicensingJobsModule`            | `api-worker`: the hourly `data-licence-billing` run on the `data-licensing` queue               |

The first source is `content`'s `ReviewDatasetSource` (`content.reviews`).

## Rules worth knowing before changing anything

- **A source is the owner's, and so is its coarseness.** It answers one fact per person and thing,
  with dimensions already coarse (a month, never an instant). The cell is the finest thing a
  licensee sees. A new kind of data is a new source in its owner's module, never a query here.
- **No column is an identifier.** `isIdentifierColumnName` (contracts) is asked by the source schema
  (the registry logs and refuses), by the dataset write, by the accumulator, and for `id` by
  a CHECK. The subject id is read to count people and to ask consent, and is in no column.
- **Consent, then k.** For every page, the page's people are looked up and only those
  `dataLicensingIncludes` admits reach `DatasetAccumulator`. A no is honoured under both bases;
  under `opt_in` (shipped), silence is a no. A cell with fewer than `k` **distinct people** is
  withheld whole. `k` is the dataset's, never below `data_licensing.k_min`, which has no default:
  nothing is released until it is written.
- **A release says how many cells it withheld, never how many people were in them.** That
  number could be subtracted.
- **One release per licence and period.** `UNIQUE (licence_id, period)` is the last word, and a
  second maker reads the winner's. An export has one period, a feed a week or a month. Releases
  are append-only.
- **Every read of a table is logged** (`data_release_downloads`), JSON or CSV. That log is
  append-only, except that erasure may null the reader.
- **Accepting freezes the terms** (`data_licences_terms_guard`). An expired licence becomes
  `expired` when it is next read, with `ended_at` set to its term's end; there is no job.
- **The flag gates beginnings only**: request, offer, accept, a new release. Reading, downloading,
  withdrawing and the consent answer never are; neither is anything about an invoice.
- **One invoice per licence and period, for the whole price** (`UNIQUE (licence_id, period)`,
  `dataLicenceBillingPeriods`): an export once when its term begins, a feed for every week or month
  its term touches, unprorated. No `fee_schedule` row is resolved: the accepted price is the contract.
- **A period is delivered only once it is paid for.** `DataReleasesService.deliver` asks
  `DataLicenceInvoicesService.settleFor`, which raises and charges the period's invoice if the run
  has not, and refuses `past_due` or `payment_pending`. A release already made is answered as is.
- **Whoever accepts a priced licence pays it** and must have a saved card; another billing member
  with a card may take the bill over. A decline makes the licence `past_due` (a column, not a
  state); nothing re-charges; paying the failed invoice by hand lifts it.

## Routes

- `GET|PUT /me/data-licensing/consent` — waived `self-service`.
- `/businesses/:id/datasets[/:datasetId]` — read on `permission.business.analytics`.
- `/businesses/:id/data-licences`:
  - `POST`, `…/:id/accept`, `…/:id/withdraw` and `POST …/:id/releases` (this period's release) on
    `permission.billing.manage`;
  - reads and `GET …/releases/:releaseId[/csv]` on `permission.business.analytics`;
  - `GET …/:id/invoices[/:invoiceId]`, `POST …/invoices/:invoiceId/pay` (`Idempotency-Key`) and
    `PUT …/:id/payer` on `permission.billing.manage` (TASK-106j).
- `/admin/dataset-sources`, `/admin/datasets[/:id][/transition|/preview]` — read on
  `permission.plan.read`, write on `permission.finance.manage`.
- `/admin/data-licences[/:id][/offer|/decline|/terminate|/releases|/downloads]` — the same pair.
- `/admin/data-licence-invoices[/:invoiceId]` — read on `permission.plan.read` (TASK-106j).
