/**
 * Digital greeting cards (TASK-176 · `EVT-17`; PRD §12 q1285; PDD §8.13).
 *
 * A card is the Invitation Style pieces — an artwork or none, a preset colour
 * or a custom hue (the text colour computed), a font, an effect — and a
 * message with optional "to" and "from" names. Drafts are their owner's;
 * sharing mints a view-only link after the text passes the policy scan.
 *
 * `GREETING_CARD_STATUSES` is written into a CHECK constraint (`${list(X)}`):
 * change it only with a migration (`check-catalogues.test.ts`).
 */

import { z } from 'zod';

import {
  InvitationArtSchema,
  InvitationEffectSchema,
  InvitationFontSchema,
  InvitationHueSchema,
  InvitationPaletteSchema,
} from './invitation-style.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

export const GREETING_CARD_STATUSES = ['draft', 'shared', 'withdrawn'] as const;
export const GreetingCardStatusSchema = z.enum(GREETING_CARD_STATUSES);
export type GreetingCardStatus = z.infer<typeof GreetingCardStatusSchema>;

/** The hard ceiling a configured message length may not exceed. */
export const GREETING_CARD_MESSAGE_CEILING = 2_000;

const NameSchema = z.string().trim().min(1).max(80);

/** What the owner writes. A colour is a preset **or** a custom hue, never both. */
export const GreetingCardWriteSchema = z
  .object({
    art: InvitationArtSchema.nullable(),
    palette: InvitationPaletteSchema.nullable(),
    customHue: InvitationHueSchema.nullable(),
    font: InvitationFontSchema,
    effect: InvitationEffectSchema,
    message: z.string().trim().min(1).max(GREETING_CARD_MESSAGE_CEILING),
    toName: NameSchema.nullable(),
    fromName: NameSchema.nullable(),
  })
  .strict()
  .refine((card) => (card.palette === null) !== (card.customHue === null), {
    message: 'Choose a colour or a custom hue.',
    path: ['palette'],
  });
export type GreetingCardWrite = z.infer<typeof GreetingCardWriteSchema>;

const HexSchema = z.string().regex(/^#[0-9a-f]{6}$/u);

/** What anybody holding the link sees — nothing about the owner but the name they wrote. */
export const GreetingCardPublicSchema = z
  .object({
    art: InvitationArtSchema.nullable(),
    background: HexSchema,
    accent: HexSchema,
    foreground: HexSchema,
    font: InvitationFontSchema,
    effect: InvitationEffectSchema,
    message: z.string(),
    toName: z.string().nullable(),
    fromName: z.string().nullable(),
  })
  .strict();
export type GreetingCardPublic = z.infer<typeof GreetingCardPublicSchema>;

/** The owner's own card. */
export const GreetingCardSchema = GreetingCardPublicSchema.extend({
  id: IdSchema,
  status: GreetingCardStatusSchema,
  palette: InvitationPaletteSchema.nullable(),
  customHue: InvitationHueSchema.nullable(),
  sharedAt: IsoDateTimeSchema.nullable(),
  updatedAt: IsoDateTimeSchema,
}).strict();
export type GreetingCard = z.infer<typeof GreetingCardSchema>;

export const GreetingCardListSchema = z
  .object({
    /** `greeting_cards` on, and `greeting_card.create` held. */
    open: z.boolean(),
    items: z.array(GreetingCardSchema),
    max: z.int().min(0),
    /** `greeting_card.message_max_length`, for the composer. */
    messageMax: z.int().min(1),
  })
  .strict();
export type GreetingCardList = z.infer<typeof GreetingCardListSchema>;

/** The link, answered once per share — only its hash is kept. */
export const GreetingCardShareSchema = z.object({ url: z.url() }).strict();
export type GreetingCardShare = z.infer<typeof GreetingCardShareSchema>;
