/**
 * Which WebSocket upgrades the room server admits by `Origin` (P75).
 */

import { describe, expect, it } from 'vitest';

import { upgradeOriginAllowed } from '../src/server.js';

const WEB = new Set(['https://staging.jeiger.app']);

describe('upgradeOriginAllowed', () => {
  it('admits a client that sends no Origin, and an allow-listed web origin', () => {
    expect(upgradeOriginAllowed(null, 'game.staging.jeiger.app', WEB)).toBe(true);
    expect(upgradeOriginAllowed('https://staging.jeiger.app', 'game.staging.jeiger.app', WEB)).toBe(
      true,
    );
  });

  it('admits the socket’s own origin in either scheme — React Native on Android sends it', () => {
    expect(
      upgradeOriginAllowed('https://game.staging.jeiger.app', 'game.staging.jeiger.app', WEB),
    ).toBe(true);
    expect(upgradeOriginAllowed('http://localhost:2567', 'localhost:2567', WEB)).toBe(true);
  });

  it('refuses any other page, a near miss, and an origin with no Host to compare', () => {
    expect(upgradeOriginAllowed('https://evil.example', 'game.staging.jeiger.app', WEB)).toBe(
      false,
    );
    expect(
      upgradeOriginAllowed(
        'https://game.staging.jeiger.app.evil.example',
        'game.staging.jeiger.app',
        WEB,
      ),
    ).toBe(false);
    expect(upgradeOriginAllowed('http://localhost:2568', 'localhost:2567', WEB)).toBe(false);
    expect(upgradeOriginAllowed('https://game.staging.jeiger.app', null, WEB)).toBe(false);
  });
});
