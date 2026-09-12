/**
 * Registering this device for push (`NOT-1`; the server half is P34's
 * `POST /me/devices`).
 *
 * ## The native token, not the Expo token
 *
 * `getDevicePushTokenAsync()` returns the raw FCM registration token or APNs
 * device token. `getExpoPushTokenAsync()` would return a handle to Expo's own
 * relay service, which is a different product: it sends through
 * `exp.host`, needs an Expo account at *send* time, and would put a third party
 * between JEIGER and its users' lock screens. `apps/api` talks to FCM and APNs
 * directly (`providers/fcm-push.adapter.ts`, `apns-push.adapter.ts`), so the
 * native token is the one that matches.
 *
 * ## It registers on every cold start, and that is the design
 *
 * The OS can rotate a token while the app is closed — after an OS update, a
 * restore, a long idle period. A registration that happened once at install
 * would go stale silently: the phone would simply stop receiving, with nobody
 * finding out. `POST /me/devices` is an upsert on the token's hash, so the
 * repeat costs one indexed write that mostly changes nothing
 * (`skipUpdateIfNoValuesChanged`), and the token is always current.
 *
 * `addPushTokenListener` covers the other case: a rotation that happens *while*
 * the app is running.
 *
 * ## Permission is asked once the user is signed in, not at first launch
 *
 * A permission sheet on the splash screen is the one that gets denied — there
 * is nothing yet to explain why the app wants it. So this is called from the
 * signed-in layout, after there is an account to attach the device to. A denial
 * is a normal state, not an error: nothing is registered, the push channel
 * logs `no_address` for that recipient, and every other channel is unaffected.
 */

import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import {
  DeviceRegistrationSchema,
  RegisteredDeviceSchema,
  type PushPlatform,
  type RegisteredDevice,
} from '@jeiger/contracts';

import { api, apiVoid } from '../api/client';
import { appVersion } from '../env';

/**
 * The Android channel every JEIGER push lands in.
 *
 * Android 8+ ignores a notification whose channel does not exist, silently, so
 * this has to be created before the first push arrives rather than in response
 * to one. `HIGH` importance is what makes it a heads-up banner: every catalogued
 * push template is something the user asked to be told about, and an RPS cycle
 * deadline held back by Doze is a forfeit (`RPS-4`).
 */
export const ANDROID_CHANNEL_ID = 'default';

/** What {@link registerDeviceForPush} answers with. */
export type PushRegistration =
  | { readonly outcome: 'registered'; readonly device: RegisteredDevice }
  | { readonly outcome: 'denied' }
  | { readonly outcome: 'unsupported' }
  | { readonly outcome: 'failed'; readonly reason: string };

/**
 * Ask for permission, get the token, register it.
 *
 * Every failure is a returned outcome rather than a throw: the caller is a
 * layout effect, and a push that cannot be set up must not stop the app
 * rendering.
 */
export async function registerDeviceForPush(): Promise<PushRegistration> {
  // A simulator has no APNs or FCM token to give, and asking produces an error
  // rather than a denial. Reporting it as unsupported keeps a developer's
  // console clean and is what Detox sees.
  if (!Device.isDevice) return { outcome: 'unsupported' };

  const platform = pushPlatform();
  if (platform === null) return { outcome: 'unsupported' };

  try {
    await ensureAndroidChannel();

    const granted = await ensurePermission();
    if (!granted) return { outcome: 'denied' };

    const token = await Notifications.getDevicePushTokenAsync();
    const value = typeof token.data === 'string' ? token.data : '';
    if (value.length === 0) return { outcome: 'failed', reason: 'the OS returned no token' };

    return { outcome: 'registered', device: await postRegistration(value, platform) };
  } catch (error) {
    return {
      outcome: 'failed',
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * `POST /me/devices`.
 *
 * The body is validated against `DeviceRegistrationSchema` *before* it is sent.
 * The API validates it too — that is the boundary that matters — but a client
 * that checks first turns a 400 nobody sees into a failure at the line that
 * built the wrong object. The token bound in particular is one the OS controls.
 */
export async function postRegistration(
  token: string,
  platform: PushPlatform,
): Promise<RegisteredDevice> {
  const body = DeviceRegistrationSchema.parse({
    token,
    platform,
    ...(Device.modelName === null ? {} : { deviceName: Device.modelName }),
    appVersion: appVersion(),
  });

  return api({ method: 'POST', path: '/me/devices', body }, RegisteredDeviceSchema);
}

/**
 * `ios` or `android`; `null` anywhere else.
 *
 * `PUSH_PLATFORMS` excludes `web` because JEIGER has no Web Push transport, so
 * a web build must not register — the row could never be delivered to.
 */
export function pushPlatform(): PushPlatform | null {
  if (Platform.OS === 'ios' || Platform.OS === 'android') return Platform.OS;
  return null;
}

/**
 * Ask only if we have not been answered.
 *
 * `requestPermissionsAsync` on a previously denied app is a no-op that resolves
 * denied — iOS never shows the sheet twice — so calling it unconditionally
 * would be harmless but would also hide the distinction between "not asked"
 * and "said no", which is what a settings screen needs to offer "open
 * Settings" instead of a button that does nothing.
 */
export async function ensurePermission(): Promise<boolean> {
  const existing = await Notifications.getPermissionsAsync();
  if (existing.granted) return true;
  if (!existing.canAskAgain) return false;

  const requested = await Notifications.requestPermissionsAsync({
    ios: { allowAlert: true, allowBadge: true, allowSound: true },
  });
  return requested.granted;
}

/** Create the Android channel. A no-op on iOS. */
export async function ensureAndroidChannel(): Promise<void> {
  if (Platform.OS !== 'android') return;

  await Notifications.setNotificationChannelAsync(ANDROID_CHANNEL_ID, {
    name: 'JEIGER',
    importance: Notifications.AndroidImportance.HIGH,
    // Matches the FCM adapter's `android: { priority: 'high' }`: both halves
    // have to agree or the platform quietly downgrades the delivery.
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
  });
}

/**
 * Re-register when the OS rotates the token while the app is running.
 *
 * @returns the unsubscribe, for a layout effect's cleanup.
 */
export function watchForTokenRotation(
  onRegistered?: (device: RegisteredDevice) => void,
): () => void {
  const subscription = Notifications.addPushTokenListener((token) => {
    const platform = pushPlatform();
    const value = typeof token.data === 'string' ? token.data : '';
    if (platform === null || value.length === 0) return;

    void postRegistration(value, platform)
      .then((device) => onRegistered?.(device))
      // A rotation the server did not hear about means this phone stops
      // receiving until the next cold start, which re-registers. Worth a log
      // and not worth a user-facing error.
      .catch(() => undefined);
  });

  return () => subscription.remove();
}

/** `DELETE /me/devices/:id` — the settings screen's "stop notifying this phone". */
export async function unregisterDevice(id: string): Promise<void> {
  await apiVoid({ method: 'DELETE', path: `/me/devices/${id}` });
}
