/**
 * The event read the API answers is the event read the clients parse.
 *
 * `@jeiger/contracts`' `EventSchema` and `OrganizerEventSchema` are **strict**,
 * and the web and the phone parse every event through them. P100b added
 * `networkId` and `networkGroupIds` to `toEventResponse` and not to the
 * contract, so every event read and create on both clients failed to parse —
 * found only when TASK-100j walked an event in a browser. Nothing compared the
 * two; this does, for each mapper and for a network event's placement too.
 */

import { describe, expect, it } from 'vitest';
import { EventSchema, OrganizerEventSchema } from '@jeiger/contracts';

import {
  toEventResponse,
  toOrganizerEventResponse,
} from '../../../src/modules/event/dto/event-response.dto.js';
import { eventRow } from './support/event-fakes.js';

const NETWORK = '0b5e5c1e-2b7a-4d1a-9c1e-1f2a3b4c5d6e';
const HOME = '1c6f6d2f-3c8b-4e2b-8d2f-2a3b4c5d6e7f';

describe('the event wire shape', () => {
  it('parses every field the public mapper writes, and nothing it does not', () => {
    const body = toEventResponse(eventRow());
    expect(EventSchema.safeParse(body).error?.issues ?? []).toEqual([]);
  });

  it('parses every field the organizer mapper writes', () => {
    const body = toOrganizerEventResponse(eventRow());
    expect(OrganizerEventSchema.safeParse(body).error?.issues ?? []).toEqual([]);
  });

  it('carries a network event’s placement through the parse', () => {
    const row = eventRow({ groupId: HOME, networkId: NETWORK, networkGroupIds: [HOME] });
    expect(OrganizerEventSchema.parse(toOrganizerEventResponse(row))).toMatchObject({
      networkId: NETWORK,
      networkGroupIds: [HOME],
    });
  });

  it('still parses a view from the release before, which sent neither', () => {
    const {
      networkId: _network,
      networkGroupIds: _groups,
      ...before
    } = toEventResponse(eventRow());
    expect(EventSchema.parse(before)).toMatchObject({ networkId: null, networkGroupIds: null });
  });
});
