'use client';

/**
 * Booking links (P81b · `RST-1`; feature map §22 "booking links, Google/Apple
 * Maps/social booking").
 *
 * A link is a ten-character code a restaurant posts somewhere — its website, a
 * map listing, a social profile — and the `source` records *where*, so
 * "sixty-one bookings came from the Google listing" is answerable without any
 * tracking of the person who clicked it.
 *
 * ## The URL comes from the API
 *
 * `BookingLink.url` is built from `notification.web_base_url`, the same config
 * row every reservation SMS links from. This app does not assemble it from an
 * origin of its own, because the first deployment whose consumer origin moved
 * would have the copied link and the texted link pointing at different places.
 *
 * ## Switching one off is never gated by a plan
 *
 * A link is posted somewhere a restaurant may no longer control. Being unable
 * to stop it because a subscription lapsed would be a platform holding a
 * business's own front door open.
 */

import { BOOKING_LINK_SOURCES, type BookingLink, type BookingLinkSource } from '@jeiger/contracts';
import { Badge, Input, Select } from '@jeiger/ui';

import { createBookingLink, setBookingLinkActive } from '@/actions/reservation.actions';
import { ActionForm, Submit } from '@/components/action-form';

export interface LinksCopy {
  readonly label: string;
  readonly labelHint: string;
  readonly source: string;
  readonly sources: Readonly<Record<BookingLinkSource, string>>;
  readonly create: string;
  readonly created: string;
  readonly url: string;
  readonly reservations: string;
  readonly turnOff: string;
  readonly turnOn: string;
  readonly changed: string;
  readonly on: string;
  readonly off: string;
}

export function CreateLinkForm({
  businessId,
  csrfField,
  copy,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
  readonly copy: LinksCopy;
}): React.JSX.Element {
  return (
    <ActionForm
      action={createBookingLink}
      csrfField={csrfField}
      hidden={{ businessId }}
      success={copy.created}
      label={copy.create}
    >
      <div className="grid items-end gap-3 sm:grid-cols-3">
        <Input name="label" label={copy.label} hint={copy.labelHint} data-testid="link-label" />
        <Select
          name="source"
          label={copy.source}
          defaultValue="website"
          options={BOOKING_LINK_SOURCES.map((source) => ({
            value: source,
            label: copy.sources[source],
          }))}
          data-testid="link-source"
        />
        <Submit data-testid="link-create">{copy.create}</Submit>
      </div>
    </ActionForm>
  );
}

export function LinkRow({
  businessId,
  link,
  csrfField,
  copy,
}: {
  readonly businessId: string;
  readonly link: BookingLink;
  readonly csrfField: React.ReactNode;
  readonly copy: LinksCopy;
}): React.JSX.Element {
  return (
    <div className="space-y-2 py-3" data-testid="booking-link" data-code={link.code}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-medium">
          {link.label} <span className="text-foreground-muted">· {copy.sources[link.source]}</span>
        </p>
        <Badge tone={link.active ? 'success' : 'neutral'}>{link.active ? copy.on : copy.off}</Badge>
      </div>

      {/*
        A read-only input rather than a paragraph: it is a value somebody
        copies, and an input gives them select-all and the browser's own copy
        affordance without this console shipping a clipboard button that fails
        silently outside a secure context.
      */}
      <Input
        readOnly
        value={link.url}
        label={copy.url}
        mono
        onFocus={(event) => event.currentTarget.select()}
        data-testid="booking-link-url"
      />

      <p className="text-sm text-foreground-muted" data-testid="booking-link-count">
        {copy.reservations}: {link.reservations}
      </p>

      <ActionForm
        action={setBookingLinkActive}
        csrfField={csrfField}
        hidden={{
          businessId,
          linkId: link.id,
          // The *next* state, not the current one — so the button says what it
          // will do and a double submit is idempotent rather than a toggle
          // that lands wherever the race left it.
          active: link.active ? '' : 'on',
        }}
        success={copy.changed}
        label={link.active ? copy.turnOff : copy.turnOn}
      >
        <Submit size="sm" variant="secondary" data-testid="booking-link-toggle">
          {link.active ? copy.turnOff : copy.turnOn}
        </Submit>
      </ActionForm>
    </div>
  );
}
