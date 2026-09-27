/**
 * Settings ▸ Plans & purchases (P78) — now the plan screen at `/plans`
 * (TASK-094i), which keeps everything this screen had (your plan, the plans at
 * the store's price, Restore purchases) and adds what the web's plan screen
 * says about each plan. Kept as a redirect so an older build's link, or a
 * README's, still lands somewhere.
 */

import { Redirect, type Href } from 'expo-router';
import { PLANS_PATH } from '@jeiger/contracts';

export default function Purchases() {
  return <Redirect href={PLANS_PATH as Href} />;
}
