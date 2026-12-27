/**
 * What `app.config.ts` declares for the store builds (TASK-109a2, MASVS).
 */

import type { ExpoConfig } from 'expo/config';

import appConfig from '../app.config';

describe('app.config', () => {
  it('backs up no app data off the device (MASVS-STORAGE-2)', () => {
    const config: ExpoConfig = appConfig({ config: {} } as Parameters<typeof appConfig>[0]);
    expect(config.android?.allowBackup).toBe(false);
  });

  it('leaves light or dark to Settings ▸ Appearance (TASK-304)', () => {
    const config: ExpoConfig = appConfig({ config: {} } as Parameters<typeof appConfig>[0]);
    expect(config.userInterfaceStyle).toBe('automatic');
  });
});
