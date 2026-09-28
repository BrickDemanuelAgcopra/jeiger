/**
 * The Guest Manager's router (P97a · `RST-2`; ADR-130 §2): which routes take
 * the add-on on (`@Requires('guest_manager')`) and which only work the floor
 * (none), and that each handler reaches its service with what the request said.
 *
 * The gate is the acceptance criterion "add-on gating", so it is asserted here
 * route by route rather than left to the `@Requires` sweep, which only knows
 * that *some* gate is present (`@RequiresPermission` satisfies it).
 */

import { describe, expect, it, vi } from 'vitest';

import { REQUIRES_KEY } from '../../../src/modules/entitlement/can/requires.guard.js';
import { GuestManagerController } from '../../../src/modules/restaurant/guest-manager/guest-manager.controller.js';
import { BUSINESS, HOST } from './support/restaurant-suite-harness.js';

const ID = 'dddddddd-0000-4000-8000-00000000dddd';

function requiresOf(handler: keyof GuestManagerController): unknown {
  return Reflect.getMetadata(REQUIRES_KEY, GuestManagerController.prototype[handler]);
}

describe('the floor’s router', () => {
  it('asks for the add-on on exactly what sets the floor up', () => {
    const gated: (keyof GuestManagerController)[] = [
      'createPlan',
      'updatePlan',
      'createSection',
      'updateSection',
      'createTable',
      'updateTable',
      'assign',
    ];
    const working: (keyof GuestManagerController)[] = [
      'state',
      'assignments',
      'archivePlan',
      'archiveSection',
      'archiveTable',
      'tableAction',
      'seat',
      'clear',
      'course',
      'unassign',
    ];
    const handlers = Object.getOwnPropertyNames(GuestManagerController.prototype).filter(
      (name) => name !== 'constructor',
    );
    expect([...gated, ...working].toSorted()).toEqual(handlers.toSorted());
    for (const handler of gated) expect(requiresOf(handler), handler).toBe('guest_manager');
    for (const handler of working) expect(requiresOf(handler), handler).toBeUndefined();
  });

  it('hands each service the business, the body and who is acting', async () => {
    const floor = {
      floor: vi.fn(async () => ({})),
      createPlan: vi.fn(async () => ({})),
      updatePlan: vi.fn(async () => ({})),
      archivePlan: vi.fn(async () => undefined),
      createSection: vi.fn(async () => ({})),
      updateSection: vi.fn(async () => ({})),
      archiveSection: vi.fn(async () => undefined),
      createTable: vi.fn(async () => ({})),
      updateTable: vi.fn(async () => ({})),
      archiveTable: vi.fn(async () => undefined),
    };
    const seating = {
      assignments: vi.fn(async () => []),
      tableAction: vi.fn(async () => ({})),
      seat: vi.fn(async () => ({})),
      clear: vi.fn(async () => ({})),
      course: vi.fn(async () => ({})),
      assign: vi.fn(async () => []),
      unassign: vi.fn(async () => undefined),
    };
    const controller = new GuestManagerController(floor as never, seating as never);
    const principal = { id: HOST } as never;
    const body = { any: 'body' } as never;

    await controller.state(BUSINESS);
    expect(floor.floor).toHaveBeenCalledWith(BUSINESS);
    await controller.assignments(BUSINESS, { from: '2026-06-16T17:00:00.000Z' });
    expect(seating.assignments).toHaveBeenCalledWith(BUSINESS, {
      from: new Date('2026-06-16T17:00:00.000Z'),
    });
    await controller.assignments(BUSINESS, {});
    expect(seating.assignments).toHaveBeenLastCalledWith(BUSINESS, {});

    await controller.createPlan(BUSINESS, principal, body);
    expect(floor.createPlan).toHaveBeenCalledWith(BUSINESS, body, HOST);
    await controller.updatePlan(BUSINESS, ID, principal, body);
    expect(floor.updatePlan).toHaveBeenCalledWith(BUSINESS, ID, body, HOST);
    await controller.archivePlan(BUSINESS, ID);
    expect(floor.archivePlan).toHaveBeenCalledWith(BUSINESS, ID);

    await controller.createSection(BUSINESS, body);
    expect(floor.createSection).toHaveBeenCalledWith(BUSINESS, body);
    await controller.updateSection(BUSINESS, ID, body);
    expect(floor.updateSection).toHaveBeenCalledWith(BUSINESS, ID, body);
    await controller.archiveSection(BUSINESS, ID);
    expect(floor.archiveSection).toHaveBeenCalledWith(BUSINESS, ID);

    await controller.createTable(BUSINESS, body);
    expect(floor.createTable).toHaveBeenCalledWith(BUSINESS, body);
    await controller.updateTable(BUSINESS, ID, body);
    expect(floor.updateTable).toHaveBeenCalledWith(BUSINESS, ID, body);
    await controller.archiveTable(BUSINESS, ID);
    expect(floor.archiveTable).toHaveBeenCalledWith(BUSINESS, ID);
    await controller.tableAction(BUSINESS, ID, body);
    expect(seating.tableAction).toHaveBeenCalledWith(BUSINESS, ID, body);

    await controller.seat(BUSINESS, principal, body);
    expect(seating.seat).toHaveBeenCalledWith(BUSINESS, body, HOST);
    await controller.clear(BUSINESS, ID, principal, body);
    expect(seating.clear).toHaveBeenCalledWith(BUSINESS, ID, body, HOST);
    await controller.course(BUSINESS, ID, body);
    expect(seating.course).toHaveBeenCalledWith(BUSINESS, ID, body);

    await controller.assign(BUSINESS, principal, body);
    expect(seating.assign).toHaveBeenCalledWith(BUSINESS, body, HOST);
    await controller.unassign(BUSINESS, ID);
    expect(seating.unassign).toHaveBeenCalledWith(BUSINESS, ID);
  });

  it('maps a refusal to its status', async () => {
    const { RestaurantRejectedError } =
      await import('../../../src/modules/restaurant/restaurant.errors.js');
    const floor = {
      createPlan: vi.fn(async () => {
        throw new RestaurantRejectedError('not_eligible', 'No add-on.', {
          featureKey: 'guest_manager',
        });
      }),
    };
    const seating = {
      seat: vi.fn(async () => {
        throw new RestaurantRejectedError('table_refused', 'Busy.', { refusal: 'overlap' });
      }),
    };
    const controller = new GuestManagerController(floor as never, seating as never);
    await expect(
      controller.createPlan(BUSINESS, { id: HOST } as never, {} as never),
    ).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      controller.seat(BUSINESS, { id: HOST } as never, {} as never),
    ).rejects.toMatchObject({
      status: 409,
    });
  });
});
