/**
 * The biometric lock, with the passcode fallback `AUTH-4` requires.
 *
 * PRD `AUTH-4`: *"biometrics fall back to device passcode without exposing
 * credentials"*, and CLAUDE.md says the same. One line does the work —
 * `disableDeviceFallback: false` — and it is worth being explicit about why the
 * *other* setting would be wrong:
 *
 * - With the fallback **on** (this code), iOS and Android present the device
 *   passcode sheet themselves when biometry fails or is unavailable. The
 *   credential never leaves the OS, the app only learns pass or fail, and
 *   somebody whose face is not recognised in the dark can still get in.
 * - With it **off**, a failed scan is a dead end. The user's only recourse is
 *   to sign out and re-enter a password — which means the "convenience" lock
 *   has made the app *less* secure, because they now type a password in public
 *   instead of showing their face.
 *
 * ## This is a gate, not an encryption key
 *
 * The token is protected by the keychain's own `WHEN_UNLOCKED` class
 * (`session/secure-store.ts`), not by this prompt. The prompt exists so that a
 * handed-over unlocked phone does not show somebody's messages, and
 * `secure-store.ts` explains why `requireAuthentication` on the keychain entry
 * itself is the wrong mechanism: it would prompt on every token read, including
 * the background ones that cannot show a prompt.
 *
 * So the honest description is "a screen lock over an already-protected
 * store" — and the settings copy says that rather than implying more.
 */

import * as LocalAuthentication from 'expo-local-authentication';

import { loadBiometricLock, saveBiometricLock } from './session/secure-store';

/** What the device can do, for the settings screen's copy. */
export interface BiometricCapability {
  /** The device has a sensor and at least one enrolled finger or face. */
  readonly available: boolean;
  /** `Face ID`, `Touch ID`, `Fingerprint`, or `Passcode` when there is no sensor. */
  readonly label: string;
  /**
   * A device with no passcode at all cannot offer the lock.
   *
   * Enabling it would produce a prompt with no way to answer — the fallback has
   * nothing to fall back to — so the settings row is disabled with an
   * explanation rather than offered and then broken.
   */
  readonly deviceSecured: boolean;
}

export async function biometricCapability(): Promise<BiometricCapability> {
  try {
    const [hasHardware, enrolled, types, securityLevel] = await Promise.all([
      LocalAuthentication.hasHardwareAsync(),
      LocalAuthentication.isEnrolledAsync(),
      LocalAuthentication.supportedAuthenticationTypesAsync(),
      LocalAuthentication.getEnrolledLevelAsync(),
    ]);

    return {
      available: hasHardware && enrolled,
      label: labelFor(types),
      deviceSecured: securityLevel !== LocalAuthentication.SecurityLevel.NONE,
    };
  } catch {
    // A platform without the module (a test runner, a web preview). Reporting
    // "unavailable" is the honest answer and keeps the settings row disabled.
    return { available: false, label: 'Passcode', deviceSecured: false };
  }
}

function labelFor(types: readonly LocalAuthentication.AuthenticationType[]): string {
  if (types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION)) return 'Face ID';
  if (types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT)) return 'Fingerprint';
  if (types.includes(LocalAuthentication.AuthenticationType.IRIS)) return 'Iris';
  return 'Passcode';
}

/**
 * Prompt, and say whether it succeeded.
 *
 * @param reason shown in the OS sheet. Written per call site because "Unlock
 * JEIGER" and "Confirm this payment" are different questions and the sheet is
 * the only place the user sees which one is being asked.
 */
export async function authenticate(reason: string): Promise<boolean> {
  try {
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: reason,
      // The whole point. See the header.
      disableDeviceFallback: false,
      // Android only: the label on the button that drops to the passcode.
      fallbackLabel: 'Use passcode',
      cancelLabel: 'Cancel',
    });
    return result.success;
  } catch {
    return false;
  }
}

/** Whether the owner has asked for the lock. */
export async function isBiometricLockEnabled(): Promise<boolean> {
  return loadBiometricLock();
}

/**
 * Turn the lock on or off.
 *
 * Turning it **on** requires passing the prompt first: enabling a lock that the
 * device cannot actually satisfy would lock the owner out of their own account
 * on the next cold start, and the only way to find out is to try it. Turning it
 * off does not, because someone who is already past the lock is already in.
 */
export async function setBiometricLock(enabled: boolean): Promise<boolean> {
  if (!enabled) {
    await saveBiometricLock(false);
    return true;
  }

  const passed = await authenticate('Confirm it is you before locking JEIGER.');
  if (!passed) return false;

  await saveBiometricLock(true);
  return true;
}
