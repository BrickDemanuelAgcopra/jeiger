/**
 * Menu Vision — a photograph of a printed menu, read by a vision model into a
 * **draft** a person reviews before anything is published (P98a · `RST-3`;
 * feature map §22 row 5, §29, §33; ADR-132).
 *
 * ## The order of the gates
 *
 * 1. The Restaurant Suite's switch (`restaurant`), for the caller's market.
 * 2. **The owner's plan** — `can('menu_vision')` asked of the business's owner
 *    (q868): the route's `@Requires('menu_vision')` reads the caller's plans,
 *    and a manager holding `permission.menu.manage` holds none of their own.
 *    That route gate is also where the `menu_vision` flag is asked, by `can()`.
 * 3. The photograph: `MEDIA_PIXELS` hands over a **derived** variant of an item
 *    this business owns — never the original, which still carries its EXIF,
 *    and nothing for an item moderation rejected.
 * 4. The prompt: `menu.vision_prompt_key`, a `vision` row that **ships
 *    unregistered** — so a fresh deployment sends no photograph to any vendor
 *    until an operator writes the prompt (the P85 arrangement). `AiService`
 *    asks the row's own feature key again, of the owner.
 *
 * ## Numbers are the server's
 *
 * The model is asked for each price **as printed** and {@link parsePrintedPrice}
 * decides what it is worth in minor units, refusing a range or a thousands
 * separator rather than guessing. A dietary word the platform does not
 * catalogue is kept aside (`unmatchedDietary`) and never put on a dish.
 *
 * ## Nothing is published by a model
 *
 * An import is a `draft` row. `apply` writes the **reviewed** draft — the same
 * schema, edited — as a new menu in one transaction; `discard` closes it. A
 * refusal at any step writes nothing.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  MENU_MAX_MENUS,
  MENU_OPEN_DRAFTS_MAX,
  MenuDraftSchema,
  MenuImportCreateSchema,
  MenuVisionOutputSchema,
  parsePrintedPrice,
  type MenuDraft,
  type MenuImport,
  type MenuImportList,
} from '@jeiger/contracts';

import { AI_ENGINE, AiRefusedError, type AiEnginePort } from '../../ai/ai.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { MEDIA_PIXELS, type MediaPixelsPort } from '../../content/media/media-pixels.port.js';
import {
  RestaurantCapabilities,
  type OwnerCallContext,
} from '../restaurant-capabilities.service.js';
import { RestaurantRejectedError, parse } from '../restaurant.errors.js';
import { MenuService, type MenuActor } from './menu.service.js';
import { MenuStore, type MenuImportRow } from './menu.store.js';

/** What a draft is called when the photograph names no menu. The manager renames it. */
export const UNNAMED_MENU = 'Menu';

/** Why Menu Vision could not run, on the wire as `cause`. */
export type MenuVisionUnavailableCause = 'disabled' | 'timeout' | 'no_owner' | string;

@Injectable()
export class MenuVisionService {
  private readonly logger = new Logger(MenuVisionService.name);

  constructor(
    private readonly store: MenuStore,
    private readonly menus: MenuService,
    private readonly capabilities: RestaurantCapabilities,
    private readonly config: ConfigStore,
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
    @Optional() @Inject(MEDIA_PIXELS) private readonly pixels: MediaPixelsPort | null = null,
  ) {}

  async import(actor: MenuActor, businessId: string, body: unknown): Promise<MenuImport> {
    const request = parse(MenuImportCreateSchema, body);
    await this.menus.assertOn(actor);
    const facts = await this.capabilities.assertMenuVision(businessId);

    if (this.ai === null || this.pixels === null || !(await this.ai.isEnabled())) {
      throw unavailable('disabled');
    }
    const context = await this.capabilities.ownerContext(facts);
    if (context === null) throw unavailable('no_owner');

    const [promptKey, timeoutMs, image] = await Promise.all([
      this.config.get('menu.vision_prompt_key'),
      this.config.get('menu.vision_timeout_ms'),
      this.config.get('menu.vision_image'),
    ]);

    const bytes = await this.pixels.bytesFor('business', businessId, [request.mediaId], image);
    const photo = bytes.get(request.mediaId);
    if (photo === undefined) {
      throw new RestaurantRejectedError(
        'invalid',
        'Choose a photograph from this restaurant’s gallery that has finished processing.',
        { field: 'mediaId' },
      );
    }

    const vocabulary = await this.menus.dietaryVocabulary();
    const text = await this.vision(
      promptKey,
      { currency: request.currency, dietary: [...vocabulary].join(', ') },
      [{ data: photo.data, mimeType: photo.mimeType }],
      context,
      timeoutMs,
    );

    const read = readMenu(text, request.currency, vocabulary);
    if (read === null) {
      this.logger.debug(`menu vision for ${businessId} produced nothing usable`);
      throw new RestaurantRejectedError(
        'vision_unreadable',
        'No menu could be read from that photograph. Try a sharper, straighter one.',
      );
    }

    return importView(
      await this.store.insertImport({
        businessId,
        mediaId: request.mediaId,
        currency: request.currency,
        draft: read.draft,
        unmatchedDietary: read.unmatchedDietary,
        createdBy: actor.userId,
      }),
    );
  }

  async get(businessId: string, importId: string): Promise<MenuImport> {
    const row = await this.store.findImport(businessId, importId);
    if (row === null) throw new RestaurantRejectedError('not_found', 'Not found.');
    return importView(row);
  }

  /** The drafts still waiting for a reviewer, newest first. Never gated: it reads work already paid for. */
  async openDrafts(businessId: string): Promise<MenuImportList> {
    const rows = await this.store.openImports(businessId, MENU_OPEN_DRAFTS_MAX);
    return { imports: rows.map(importView) };
  }

  /**
   * Publish the reviewed draft as a new menu. No plan is asked: the reading
   * was paid for when it was made, and finishing it is not a second use of
   * Menu Vision (ADR-089 §2's "a lapsed plan never traps work in progress").
   */
  async apply(
    actor: MenuActor,
    businessId: string,
    importId: string,
    body: unknown,
  ): Promise<MenuImport> {
    const draft = parse(MenuDraftSchema, body);
    await this.menus.assertOn(actor);
    const current = await this.store.findImport(businessId, importId);
    if (current === null) throw new RestaurantRejectedError('not_found', 'Not found.');
    if (current.status !== 'draft') throw closed(current);

    const known = await this.menus.dietaryVocabulary();
    const unknown = draft.sections
      .flatMap((s) => s.items.flatMap((i) => i.dietary))
      .filter((k) => !known.has(k));
    if (unknown.length > 0) {
      throw new RestaurantRejectedError(
        'invalid',
        'Every dietary mark must be one the platform catalogues.',
        {
          field: 'dietary',
          unknown: [...new Set(unknown)],
        },
      );
    }
    const counts = await this.store.counts(businessId, null);
    if (counts.menus >= MENU_MAX_MENUS) {
      throw new RestaurantRejectedError(
        'menu_limit',
        `A restaurant keeps at most ${MENU_MAX_MENUS} menus.`,
        {
          limit: MENU_MAX_MENUS,
        },
      );
    }

    const applied = await this.store.applyImport(businessId, importId, draft, actor.userId);
    if (applied === null) throw closed(current);
    return importView(applied);
  }

  async discard(businessId: string, importId: string): Promise<MenuImport> {
    const current = await this.store.findImport(businessId, importId);
    if (current === null) throw new RestaurantRejectedError('not_found', 'Not found.');
    const discarded = await this.store.discardImport(businessId, importId);
    if (discarded === null) throw closed(current);
    return importView(discarded);
  }

  /**
   * One bounded vision call. The engine's `timeoutMs` abandons the vendor
   * call; the outer race bounds the gates in front of it (the P84c idiom).
   */
  private async vision(
    promptKey: string,
    variables: Readonly<Record<string, string>>,
    images: readonly { readonly data: Buffer; readonly mimeType: string }[],
    context: OwnerCallContext,
    timeoutMs: number,
  ): Promise<string> {
    const engine = this.ai as AiEnginePort;
    let timer: NodeJS.Timeout | undefined;
    const bound = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    const running = engine.vision(promptKey, variables, images, context, { timeoutMs });
    running.catch(() => undefined);
    try {
      const outcome = await Promise.race([running, bound]);
      if (outcome === 'timeout') throw unavailable('timeout');
      return outcome.text;
    } catch (error) {
      if (error instanceof RestaurantRejectedError) throw error;
      if (error instanceof AiRefusedError) {
        throw unavailable(
          error.reason,
          error.denyReason === null ? {} : { denyReason: error.denyReason },
        );
      }
      this.logger.warn(
        `menu vision call failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      throw unavailable('provider_error');
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}

/**
 * The model's answer as a draft, or `null` when it is not a menu.
 *
 * Tolerates a Markdown code fence around the JSON — models add one whatever
 * the prompt says — and nothing else: prose before or after is not a menu.
 */
export function readMenu(
  text: string,
  currency: string,
  vocabulary: ReadonlySet<string>,
): { draft: MenuDraft; unmatchedDietary: string[] } | null {
  const fenced = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/u.exec(text);
  let json: unknown;
  try {
    json = JSON.parse(fenced?.[1] ?? text);
  } catch {
    return null;
  }
  const output = MenuVisionOutputSchema.safeParse(json);
  if (!output.success) return null;

  const unmatched = new Set<string>();

  const candidate = {
    name: blankToNull(output.data.name) ?? UNNAMED_MENU,
    description: null,
    sections: output.data.sections.map((section) => ({
      name: section.name,
      description: blankToNull(section.description),
      items: section.items.map((item) => {
        const dietary: string[] = [];
        for (const word of item.dietary ?? []) {
          const key = word
            .trim()
            .toLowerCase()
            .replace(/[\s-]+/gu, '_');
          if (vocabulary.has(key)) {
            if (!dietary.includes(key)) dietary.push(key);
          } else if (word.trim() !== '') {
            unmatched.add(word.trim());
          }
        }
        return {
          name: item.name,
          description: blankToNull(item.description),
          priceMinor: parsePrintedPrice(item.price, currency),
          dietary,
        };
      }),
    })),
  };
  const draft = MenuDraftSchema.safeParse(candidate);
  if (!draft.success) return null;
  return { draft: draft.data, unmatchedDietary: [...unmatched].slice(0, 50) };
}

const blankToNull = (value: string | null | undefined): string | null =>
  value === null || value === undefined || value.trim() === '' ? null : value.trim();

function importView(row: MenuImportRow): MenuImport {
  return {
    id: row.id,
    businessId: row.businessId,
    mediaId: row.mediaId,
    currency: row.currency,
    status: row.status,
    draft: row.draft,
    unmatchedDietary: [...row.unmatchedDietary],
    appliedMenuId: row.appliedMenuId,
    createdAt: row.createdAt.toISOString(),
  };
}

function unavailable(
  cause: MenuVisionUnavailableCause,
  details: Readonly<Record<string, unknown>> = {},
): RestaurantRejectedError {
  return new RestaurantRejectedError(
    'vision_unavailable',
    'Menu Vision is not available right now.',
    {
      cause,
      ...details,
    },
  );
}

function closed(row: MenuImportRow): RestaurantRejectedError {
  return new RestaurantRejectedError('import_closed', `This import was already ${row.status}.`, {
    status: row.status,
  });
}
