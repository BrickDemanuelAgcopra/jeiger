/**
 * The reply form's shape.
 *
 * `REPLY_TEXT_CEILING` is `@jeiger/contracts`' own bound and is imported rather
 * than restated: a form that allowed more than the API accepts is a form whose
 * submit button reports a 422 somebody has to decode.
 */

import { REPLY_TEXT_CEILING, ReplyVisibilitySchema } from '@jeiger/contracts';
import { z } from 'zod';

export const ReviewReplyFormSchema = z
  .object({
    /*
     * No default. A reply that went out publicly because a `<select>` opened on
     * "public" is the mistake this whole field exists to prevent, so the form
     * makes the choice and the schema refuses an absent one.
     */
    visibility: ReplyVisibilitySchema,
    body: z.string().trim().min(1, 'Write something.').max(REPLY_TEXT_CEILING),
  })
  .strict();
export type ReviewReplyForm = z.infer<typeof ReviewReplyFormSchema>;
