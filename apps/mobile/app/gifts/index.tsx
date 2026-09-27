/** `jeiger://gifts` has no screen of its own; received gifts are the more common reason to come (the web's `/gifts`). */

import { Redirect } from 'expo-router';

export default function GiftsIndex() {
  return <Redirect href="/gifts/received" />;
}
