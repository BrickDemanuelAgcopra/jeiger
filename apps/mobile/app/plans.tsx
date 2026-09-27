/**
 * `/plans` — where every upgrade prompt links (`plansPath`, contracts), the
 * web's plan screen (P94a), and the path an ad slot's **Remove ads** opens
 * (TASK-094h · feature map §39).
 *
 * On the phone plans are sold by the store, so this is Settings ▸ Plans &
 * purchases for now; TASK-094i's fuller plan screen replaces this redirect.
 * `?promptId=` is dropped: a store purchase cannot carry it (the store verify
 * takes no prompt, q819), so an upgrade bought here is not attributed to the
 * serve that prompted it (PRD §12 q852). `?plan=` is dropped too — the store
 * screen lists every plan it can sell.
 *
 * Without this file a web link to `/plans` — which Android's association
 * opens in the app — landed on the not-found screen.
 */

import { Redirect } from 'expo-router';

export default function Plans() {
  return <Redirect href="/settings/purchases" />;
}
