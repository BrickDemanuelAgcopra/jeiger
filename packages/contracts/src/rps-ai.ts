/**
 * The one line the trash-talk bot is allowed to say (P84c · `AI-1`, `RPS-8`;
 * feature map §33's "New:" row; ADR-098).
 *
 * ## It is platform copy, not a message between the players
 *
 * PRD §12 q340 is the rule this feature had to be designed around, not around:
 * `RpsRoomEmoteSchema` carries an emote **id** precisely so that the room is
 * not a free-text channel between two people who may be strangers matched for
 * a date, outside every moderation step `modules/social` applies.
 *
 * A generated line does not breach that, and the difference is worth stating
 * because the emote schema's comment is the first thing a reviewer will cite.
 * An emote is **relayed**: one player composes it, the room hands it to the
 * other, and JEIGER is the pipe. A banter line is **published**: nobody
 * composes it, both seats see the same words at the same moment, and JEIGER is
 * the author — the same standing `outcomeTextFor`'s hand-written "You lost the
 * match on a forfeit" already has. So it broadcasts rather than relaying, it
 * carries no seat, and no client may send one.
 *
 * ## The model is shown a scoreboard and nothing else
 *
 * P81a's rule for the waitlist estimate: numbers only. The prompt gets the
 * cycle number, the two hands, how the cycle ended, which **seat** won and the
 * running score. No account id, no display name, no event title, no city. A
 * line that named somebody would be a line the other player could screenshot,
 * and a model that was never told a name cannot use one.
 *
 * ## One line, and nothing is truncated
 *
 * `parseRpsBanter` refuses an answer that is empty, longer than the deployment
 * allows, or more than one line. Cutting a joke at ninety characters and
 * broadcasting the first half to two people is worse than saying nothing —
 * which, here, is the ordinary state: every refusal leaves the cycle with no
 * banter and every surface renders exactly what it did before.
 */

import { z } from 'zod';

/**
 * The hardest bound a deployment may set on a line.
 *
 * `rps.trash_talk_max_length` is the product rule and this is the ceiling over
 * it — `min(token_limit, ai.max_input_tokens)`'s shape. Two hundred characters
 * is already twice what fits above an arena without wrapping into the scene.
 */
export const RPS_BANTER_HARD_MAX = 200;

/** What the model is asked to return. Non-strict: a model adds fields. */
const BanterOutputSchema = z.object({ line: z.string() });

/**
 * The single line in a completion, or `null`.
 *
 * `null` for prose instead of JSON, an empty line, a line over `maxLength`, and
 * a line containing a newline — the last because "one line" is what every
 * surface that renders it has been told to expect, and a second line would lay
 * itself out wherever the CSS happened to allow.
 */
export function parseRpsBanter(text: string, maxLength: number): string | null {
  let json: unknown;
  try {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end < start) return null;
    json = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }

  const parsed = BanterOutputSchema.safeParse(json);
  if (!parsed.success) return null;

  const line = parsed.data.line.trim();
  const ceiling = Math.min(maxLength, RPS_BANTER_HARD_MAX);
  if (line.length === 0 || line.length > ceiling) return null;
  if (/[\r\n]/u.test(line)) return null;
  return line;
}
