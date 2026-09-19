import { redirect } from 'next/navigation';

/** `/gifts` has no page of its own; received gifts are the more common reason to come. */
export default function GiftsIndex(): never {
  redirect('/gifts/received');
}
