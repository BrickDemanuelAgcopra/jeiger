/**
 * `BUSINESS_QA` — what `modules/content`'s Q&A needs to know about the listing
 * it is asked about (P83a · `QA-1`; ADR-091).
 *
 * `content` may not read `businesses`, `business_categories` or
 * `business_attribute_values`, and a Q&A section is about one. The owner
 * answers two questions and nothing else:
 *
 * 1. **{@link BusinessQaPort.facts}** — is the listing public, what is it
 *    called, what is its slug (the deep link in the new-answer notice is
 *    `/biz/<slug>/qa/<id>`), which categories decide whether it has a Q&A
 *    section at all, and which country its rules resolve at. Batched, because
 *    the moderation console pages answers across many listings.
 * 2. **{@link BusinessQaPort.grounding}** — the listing's own words, for the
 *    RAG answer. One listing at a time, because it is only ever assembled for
 *    the one business somebody is asking about.
 *
 * Deliberately **not** `SERVICE_PROVIDERS`, whose header says in as many
 * words: *"no descriptions, no hours, no attributes"*. Widening that port so a
 * second consumer could reuse it would give `modules/services` a listing's
 * prose it has no business holding. Two narrow ports, each named for what its
 * consumer asks — the `GROUP_EVENTS` / `EVENT_DATE_FACTS` arrangement.
 *
 * Visibility, "may this person act as the owner" and the display name are
 * **not** here: `ContentSubjectRegistry` already answers all three for
 * `'business'`, and a second answer to a question the platform has already
 * decided once is how two surfaces come to disagree about who owns a listing.
 */

export const BUSINESS_QA = Symbol.for('jeiger:business:qa');

export interface BusinessQaFacts {
  readonly businessId: string;
  readonly name: string;
  /** What `/biz/[slug]` resolves by, and what the notice's deep link carries. */
  readonly slug: string;
  /** Only a published listing has a Q&A section. */
  readonly published: boolean;
  /** Primary first. Empty when the listing is filed under nothing. */
  readonly categoryIds: readonly string[];
  /** ISO-3166-1 alpha-2 of the listing's location, when it resolves to one. */
  readonly country: string | null;
}

/**
 * The listing's own copy, as one piece of grounding.
 *
 * Every field is text a visitor can already read on the business page — this
 * port opens nothing that was not public. Nothing here is a person: no owner
 * name, no contact address, no phone number. A model is asked "what does this
 * business say about itself", and an answer that quoted the owner's email
 * would be a disclosure nobody asked for.
 */
export interface BusinessQaGrounding {
  readonly name: string;
  readonly description: string | null;
  readonly specialties: readonly string[];
  readonly history: string | null;
  readonly highlights: readonly string[];
  readonly priceLevel: number | null;
  /** The public postal address, formatted on one line; `null` when it has none. */
  readonly address: string | null;
  /** `Wi-Fi: Free`, `Parking: Street` — the label pairs the page shows. */
  readonly attributes: readonly { readonly label: string; readonly value: string }[];
  /** `Mon 09:00–17:00`, one line per day the listing states hours for. */
  readonly hours: readonly string[];
}

export interface BusinessQaPort {
  /** Facts for each id that exists. A missing id is absent from the map. */
  facts(businessIds: readonly string[]): Promise<ReadonlyMap<string, BusinessQaFacts>>;
  /** The listing's words, or `null` when no such listing exists. */
  grounding(businessId: string): Promise<BusinessQaGrounding | null>;
}
