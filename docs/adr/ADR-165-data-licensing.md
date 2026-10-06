# ADR-165 — Data licensing: a catalogue over owners' sources, k-anonymous releases, consent

- **Status:** Accepted
- **Date:** 2026-10-04
- **Task:** TASK-106d (licence invoicing is TASK-106j, the console TASK-106f — TASK-106m since the 2026-10-05 split —, the dashboard and
  consent screens TASK-106g — TASK-106r since the 2026-10-05 split —, the phone TASK-106h)
- **Refs:** PRD `MON-3` ("data licensing") · feature map §39 row "Data licensing (reviews,
  location data, product/event/attendance insights, anonymized aggregates)": Enterprises
  "Request dataset / license"; Super Admin "Dataset catalog, licensing terms, anonymization &
  consent rules, delivery (feed/export), license invoicing, audit" · §40 Monetization ▸ Data
  Licensing · PDD §4 (`monetization`), §5.2, §13 · ADR-089 (the analytics source registry),
  ADR-092 §8 (a floor that counts searches is not k-anonymity) · PRD §12 q1116–q1123 (new)

## Context

Feature map §39 sells data to enterprises and names what the Super Admin needs to do it, but no
document says what a dataset is, what anonymised means, whose consent counts or how data is
delivered. Every kind of data it lists — reviews, locations, products, events, attendance —
belongs to another module, and CLAUDE.md forbids reading another module's tables.

Two things existed already. `AnalyticsSourceRegistry` (P89) is how fifteen owners contribute
figures without anybody reading their tables. And q569 recorded the trap of a "floor" that
counts rows rather than people: it is not k-anonymity, and one person clears it.

## Decision

### 1. A dataset is a source, a selection and a `k`

`datasets` names one registered **source**, the **dimensions** a cell is grouped by and the
**measures** a cell sums, both chosen from what the source declares, and its `k`. An
administrator writes a draft, previews it (counts only, never rows), publishes it, and may later
retire it. Only a draft is edited: a published one is what licences were agreed on. Retiring
stops new requests and offers; an active licence keeps its deliveries until it ends.

### 2. Owners contribute sources; nobody reads their tables

`DatasetSourceRegistry` is dependency-free and `@Global()`. An owner registers a descriptor (key,
title, what one person in it is, its columns) and a pager over its own rows. A page is
**facts**: one per person and thing, with the subject id, dimension values already coarse (a
month, never an instant) and integer measures. The first source is `content.reviews`: published
reviews by kind of thing reviewed, UTC month and rating, one review each. It has no location: the
listing's place is `business`'s, and there is no port for it yet (q1122).

**No column can be an identifier.** A name whose `_`-separated parts include `id`, `user`,
`email`, `name`, `address`, `lat`, `text` and the like (`IDENTIFIER_NAME_PARTS`) is refused:

- by the source schema, so the registry logs and refuses a source that declares one;
- by `DatasetWriteSchema`;
- by `DatasetAccumulator`;
- by the `datasets_no_identifier_check` CHECK, for the `id` part.

The subject id is read only to count people and to ask their consent, and is in no column the
anonymisation writes.

### 3. Anonymisation: consent first, then k-anonymous cells

`DatasetAccumulator` (contracts, property-tested) does three things:

- groups the consented facts by the selected dimensions;
- counts **distinct people** per cell, so a person with ten reviews in a cell is one person;
- **withholds every cell with fewer than `k` people whole**, measures and all.

A release reports how many cells it withheld, never how many people were in them: that number
could be subtracted to find one person.

`k` is the dataset's, never below `data_licensing.k_min`, which ships with **no default**. That
is the configuration catalogue's rule for a number that decides against people. Until an
administrator writes it, previews and releases answer `not_configured` (q1116).

Consent is the person's own answer (`data_licensing_consents`, `/me/data-licensing/consent`).
`data_licensing.consent_basis` decides what silence means:

- `opt_in` (shipped): only people who said yes are counted;
- `opt_out`: everybody is counted until they say no.

Under either basis, a person who said no is **not in the input**, rather than merely uncounted.
The property test states it as "the release equals the one made without them" (q1117).

### 4. Delivery: pulled, once per period, recorded on every read

A licence is an **export** (one release) or a **feed** (one release per ISO week or UTC month
while in force). The licensee asks for the current period's release. The first ask in a period
makes it, and every later ask answers the same row (`UNIQUE (licence_id, period)`), however many
people press at once. There is no queue and no push: a period nobody asks for is a release nobody
needed (q1119).

A release stores its table (`rows_json`, capped at 50 000 rows; q1120) with the `k`, the basis
and a SHA-256 of its canonical JSON. It is **append-only**, because what was delivered is
evidence.

Every read of a table writes `data_release_downloads`: who, which release, JSON or CSV, and when.
This is the access half of §39's "audit". It is append-only except that erasure may forget the
reader. The CSV neutralises spreadsheet formulas.

### 5. Licences: requested, offered, accepted — and frozen

The licensee's machine has six actions:

- the business's billing member **requests** (purpose, delivery, cadence);
- an administrator **offers** terms (dates, price, permitted use), may offer again until
  accepted, or **declines** with a note;
- the billing member **accepts** or **withdraws**;
- an administrator **terminates** an active licence with a note;
- an active licence **expires** at its end, settled on the next read with `ended_at` set to the
  term's end.

Accepting is the agreement. `data_licences_terms_guard` freezes the delivery, the dates, the
price and the terms from then on. One open licence is allowed per business and dataset, by a
partial unique index. Every administrator's act is audited in its own transaction; the business's
acts are recorded on the row.

The price is on the terms and is **not charged here**: collecting it is TASK-106j, which
also decides whether a negotiated price should become a `fee_schedule` row (q1123).

### 6. Who

The licensee is a **business** (q1121). In the business's dashboard:

- requesting, accepting, withdrawing and asking for the period's release ask
  `permission.billing.manage` — the people who commit its money (a release is a write, and a feed
  will be billed per period);
- reading the catalogue, the licences and the releases, and downloading one, ask
  `permission.business.analytics`, a read the Read-only Auditor also holds.

Administrators read on `permission.plan.read` and write on `permission.finance.manage`.

§29 sells no tier, so the `data_licensing` flag gates no feature key. It is asked in the services
at the acts that begin something: a request, an offer, an acceptance and a new release. Reading,
downloading, withdrawing and the consent answer are never gated.

## Consequences

- A new kind of licensed data is a source in its owner's module. Nothing in this module changes,
  and the anonymisation, consent and audit apply to it unchanged.
- An install releases nothing until `data_licensing.k_min` is written, and under `opt_in` a
  release counts nobody until people opt in. Both are deliberate.
- Releases are k-anonymous per release only. Two datasets over one source at different
  granularities, or a feed's successive periods, can be differenced, and a cell can be dominated
  by one person's measure. No noise is added (q1118).
- `api-worker` composes only the data-rights half (`DataLicensingDataRightsModule`), because
  releases are made in `api-core`.
- Erasure deletes the consent answer, which under `opt_in` takes the person out of every later
  release. It detaches licences, downloads and datasets from the account. A release names nobody,
  so there is nothing in one to erase.

## As built on the dashboard and the web (TASK-106r)

- **One node, on the read.** Every write is taken on a dataset or licence only the read shows, so
  the dashboard's **Data licensing** node is drawn on `permission.business.analytics`, and Request,
  Accept, Withdraw and "Get this period's release" are drawn only for a member who also holds
  `permission.billing.manage`; others see a sentence naming it. Of the shipped business roles only
  the Owner holds both, and Billing Only — which holds the write alone — gets no node (PRD §12 q1145).
- **A read that is a download is opened on purpose.** Asking for a release lands on the licence, not
  on the table; the table page and the CSV (proxied by the dashboard's own route) are the only
  callers of the recorded reads, and each says it is recorded.
- **The consent switch** is on the web's `/settings/privacy`, beside the data export. It is drawn
  checked exactly when `included` (a release made now would count the person), says whether that is
  their answer or the rule for silence, and stores the switch's state as their answer under either
  basis. The phone's Settings ▸ Privacy carries the same switch (TASK-106h), its sentence chosen by
  contracts' `dataLicensingConsentState` — the web's rule, moved — so the two cannot explain one answer
  differently. A refusal that is a deliberate 503 (`not_configured`, `source_unavailable`) reaches the
  dashboard without its reason (q680), so it is worded by its status (q1146).

## References

`packages/contracts/src/data-licensing.ts`; `apps/api/src/migrations/1789011000000-DataLicensing.ts`;
`apps/api/src/modules/monetization/data-licensing/`; `apps/api/src/modules/content/reviews/review-dataset.source.ts`;
`apps/api/test/integration/data-licensing.integration.test.ts`; `packages/contracts/test/data-licensing.test.ts`.
