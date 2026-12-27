/**
 * The phone's own share sheet (TASK-304).
 *
 * Share on a card and on the product screen had recorded the action and then
 * printed the address on the screen; nothing was ever offered to send it with.
 */

import { Share } from 'react-native';

/** Offer `url`; whether the person sent it (Android cannot tell, and says yes). */
export async function shareLink(url: string, title: string): Promise<boolean> {
  const result = await Share.share({ message: url, title }, { dialogTitle: title });
  return result.action === Share.sharedAction;
}
