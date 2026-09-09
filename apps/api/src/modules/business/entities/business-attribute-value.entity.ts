/**
 * `business_attribute_values` — `BIZ-1`'s "amenities, services, payment
 * methods, accessibility, parking, Wi-Fi, pet, tipping, outdoor seating etc."
 * (`TAX-3`, feature map §7).
 *
 * One row per business per attribute, primary key `(business_id, attribute_id)`
 * — the arrangement `profile_field_values` has, for the same reason: "which
 * payment methods" is *one* answer holding a list, so two concurrent saves
 * resolve to one row rather than two that disagree, and the write is an upsert
 * with no read in front of it.
 *
 * **The value's shape belongs to the attribute, not to this table.** `TAX-3`
 * gives an attribute one of five types and an administrator adds attributes at
 * runtime, so a typed column would have to be five columns of which four are
 * always null. `AttributeService`'s catalogue is what the write path validates
 * against — the same split `profile_field_values` makes against
 * `profile_fields`.
 *
 * Both foreign keys cascade. A business removed takes its answers with it, and
 * an attribute an administrator retires must not leave rows whose
 * `attribute_id` resolves to nothing — `TAX-3` allows a delete, unlike the
 * profile field catalogue where a field is disabled rather than removed.
 */

import { Column, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity({ name: 'business_attribute_values' })
/** P21's filter build: everyone who answered one attribute. */
@Index('business_attribute_values_attribute_idx', ['attributeId'])
export class BusinessAttributeValueRow {
  @PrimaryColumn({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @PrimaryColumn({ name: 'attribute_id', type: 'uuid' })
  attributeId!: string;

  /** Shaped by the attribute's `type`; validated against the catalogue on write. */
  @Column({ name: 'value_json', type: 'jsonb' })
  value!: unknown;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
