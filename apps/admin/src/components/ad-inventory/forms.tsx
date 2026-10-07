'use client';

/**
 * Syndication networks and email inventory — forms and buttons (TASK-106n ·
 * `MON-3`). Each control is drawn from `lib/ad-inventory-consoles.ts`, so a
 * press the service would refuse is not offered; the service still judges it,
 * and its refusal is shown here. Forms whose refusal is expected dispatch from
 * `onSubmit` (`useKeptForm`, P88e) and keep their boxes.
 */

import { useActionState } from 'react';
import { Button, Input, Select } from '@jeiger/ui';
import {
  EMAIL_AD_POSITIONS,
  EMAIL_AD_TEMPLATES,
  type AdNetwork,
  type EmailAdBooking,
  type EmailAdSlot,
} from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  createNetworkAction,
  createSlotAction,
  decideBookingAction,
  moveNetworkAction,
  moveSlotAction,
  renameSlotAction,
  updateNetworkAction,
} from '@/actions/ad-inventory.actions';
import { FormMessage } from '@/components/form-message';
import { selectError } from '@/components/select-error';
import { TextareaField } from '@/components/textarea-field';
import { fieldErrorOf, useKeptForm } from '@/components/use-kept-form';
import {
  BOOKING_DECISION_LABELS,
  NETWORK_MOVE_LABELS,
  SLOT_MOVE_LABELS,
  bookingDecisionsFor,
  decisionNeedsNote,
  networkEditable,
  networkMovesToDraw,
  slotMovesFor,
} from '@/lib/ad-inventory-consoles';

type Result = ActionResult<null> | undefined;

/** Add a network as a draft. */
export function NetworkForm({
  adapters,
  csrfField,
}: {
  /** The adapters installed in this deployment — none ships (q1125). */
  readonly adapters: readonly string[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(createNetworkAction);
  return (
    <form {...formProps} className="space-y-4" aria-label="Add a network">
      {csrfField}
      <div className="grid gap-3 sm:grid-cols-3">
        <Input
          id="new-network-key"
          name="key"
          label="Key"
          mono
          required
          maxLength={40}
          hint="What its fee row and report name it, e.g. partner_net."
          error={fieldErrorOf(result, 'key')}
        />
        <Input
          id="new-network-name"
          name="name"
          label="Name"
          required
          maxLength={80}
          error={fieldErrorOf(result, 'name')}
        />
        <Input
          id="new-network-adapter"
          name="adapter"
          label="Adapter"
          mono
          required
          maxLength={40}
          hint={
            adapters.length === 0
              ? 'No adapter is installed here, so the network cannot be activated yet.'
              : `Installed: ${adapters.join(', ')}.`
          }
          error={fieldErrorOf(result, 'adapter')}
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" loading={pending}>
          Add network
        </Button>
        <span className="text-sm text-foreground-muted">Added as a draft; it runs nothing.</span>
      </div>
      <FormMessage state={result} />
    </form>
  );
}

/** One network's moves and its edit — what `networkMovesToDraw` and `networkEditable` allow. */
export function NetworkControls({
  network,
  csrfField,
}: {
  readonly network: AdNetwork;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [moved, move, moving] = useActionState<Result, FormData>(moveNetworkAction, undefined);
  const { result, pending, formProps } = useKeptForm(updateNetworkAction);
  const { moves, activateWaits } = networkMovesToDraw(network);
  const editable = networkEditable(network.status);
  if (moves.length === 0 && !editable.name) {
    return <p className="text-sm text-foreground-muted">Retired for good.</p>;
  }
  return (
    <div className="space-y-3">
      {moves.length === 0 ? null : (
        <form action={move} className="flex flex-wrap items-center gap-2">
          {csrfField}
          <input type="hidden" name="networkId" value={network.id} />
          {moves.map((name) => (
            <Button
              key={name}
              type="submit"
              name="move"
              value={name}
              size="sm"
              variant={name === 'retire' ? 'secondary' : 'primary'}
              loading={moving}
              aria-label={`${NETWORK_MOVE_LABELS[name].label} ${network.name}`}
            >
              {NETWORK_MOVE_LABELS[name].label}
            </Button>
          ))}
        </form>
      )}
      {activateWaits ? (
        <p className="text-sm text-warning">
          Activate appears once the adapter “{network.adapter}” is installed in this deployment.
        </p>
      ) : null}
      <FormMessage state={moved} />
      {editable.name ? (
        <form
          {...formProps}
          className="flex flex-wrap items-end gap-2"
          aria-label={`Edit ${network.name}`}
        >
          {csrfField}
          <input type="hidden" name="networkId" value={network.id} />
          <Input
            id={`network-${network.id}-name`}
            name="name"
            label="Name"
            required
            maxLength={80}
            defaultValue={network.name}
            error={fieldErrorOf(result, 'name')}
          />
          {editable.adapter ? (
            <Input
              id={`network-${network.id}-adapter`}
              name="adapter"
              label="Adapter"
              mono
              required
              maxLength={40}
              defaultValue={network.adapter}
              error={fieldErrorOf(result, 'adapter')}
            />
          ) : null}
          <Button type="submit" size="sm" variant="secondary" loading={pending}>
            Save
          </Button>
          <FormMessage state={result} />
        </form>
      ) : null}
    </div>
  );
}

/** Add a slot to an email template, as a draft. */
export function SlotForm({
  csrfField,
}: {
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(createSlotAction);
  return (
    <form {...formProps} className="space-y-4" aria-label="Add a slot">
      {csrfField}
      <div className="grid gap-3 sm:grid-cols-3">
        <Select
          id="new-slot-template"
          name="templateKey"
          label="Email"
          defaultValue={EMAIL_AD_TEMPLATES[0]}
          options={EMAIL_AD_TEMPLATES.map((template) => ({ value: template, label: template }))}
          hint={selectError(
            fieldErrorOf(result, 'templateKey'),
            'Only the newsletter carries ads (q1129).',
          )}
        />
        <Select
          id="new-slot-position"
          name="position"
          label="Position"
          defaultValue={EMAIL_AD_POSITIONS[0]}
          options={EMAIL_AD_POSITIONS.map((position) => ({ value: position, label: position }))}
          hint={selectError(fieldErrorOf(result, 'position'), 'One slot per email and position.')}
        />
        <Input
          id="new-slot-name"
          name="name"
          label="Slot name"
          required
          maxLength={80}
          hint="What a business books it by."
          error={fieldErrorOf(result, 'name')}
        />
      </div>
      <Button type="submit" size="sm" loading={pending}>
        Add slot
      </Button>
      <FormMessage state={result} />
    </form>
  );
}

/** One slot's moves (open, close, reopen) and its rename. */
export function SlotControls({
  slot,
  csrfField,
}: {
  readonly slot: EmailAdSlot;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [moved, move, moving] = useActionState<Result, FormData>(moveSlotAction, undefined);
  const { result, pending, formProps } = useKeptForm(renameSlotAction);
  return (
    <div className="space-y-2">
      <form action={move} className="flex flex-wrap items-center gap-2">
        {csrfField}
        <input type="hidden" name="slotId" value={slot.id} />
        {slotMovesFor(slot.status).map((name) => (
          <Button
            key={name}
            type="submit"
            name="move"
            value={name}
            size="sm"
            variant={name === 'close' ? 'secondary' : 'primary'}
            loading={moving}
            aria-label={`${SLOT_MOVE_LABELS[name].label} ${slot.name}`}
          >
            {SLOT_MOVE_LABELS[name].label}
          </Button>
        ))}
      </form>
      <FormMessage state={moved} />
      <form
        {...formProps}
        className="flex flex-wrap items-end gap-2"
        aria-label={`Rename ${slot.name}`}
      >
        {csrfField}
        <input type="hidden" name="slotId" value={slot.id} />
        <Input
          id={`slot-${slot.id}-name`}
          name="name"
          label="Name"
          required
          maxLength={80}
          defaultValue={slot.name}
          error={fieldErrorOf(result, 'name')}
        />
        <Button type="submit" size="sm" variant="secondary" loading={pending}>
          Rename
        </Button>
        <FormMessage state={result} />
      </form>
    </div>
  );
}

/** Approve or reject one booking in review; the note is required to reject. */
export function BookingDecision({
  booking,
  csrfField,
}: {
  readonly booking: EmailAdBooking;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element | null {
  const { result, pending, formProps } = useKeptForm(decideBookingAction);
  const decisions = bookingDecisionsFor(booking.status);
  if (decisions.length === 0) return null;
  return (
    <form
      {...formProps}
      className="space-y-2"
      aria-label={`Decide booking ${booking.id.slice(0, 8)}`}
    >
      {csrfField}
      <input type="hidden" name="bookingId" value={booking.id} />
      <TextareaField
        id={`booking-${booking.id}-note`}
        name="note"
        label="Note"
        rows={2}
        maxLength={500}
        hint={`Needed to ${decisions
          .filter((decision) => decisionNeedsNote(decision))
          .map((decision) => BOOKING_DECISION_LABELS[decision].label.toLowerCase())
          .join(', ')}; optional to approve. The business reads it.`}
        error={fieldErrorOf(result, 'note')}
      />
      <div className="flex flex-wrap gap-2">
        {decisions.map((decision) => (
          <Button
            key={decision}
            type="submit"
            name="decision"
            value={decision}
            size="sm"
            variant={decision === 'reject' ? 'secondary' : 'primary'}
            loading={pending}
          >
            {BOOKING_DECISION_LABELS[decision].label}
          </Button>
        ))}
      </div>
      <FormMessage state={result} />
    </form>
  );
}
