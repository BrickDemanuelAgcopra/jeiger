/**
 * The extras form's controls and reader — TASK-243d (`RST-6`, `RST-7`;
 * ADR-181 §5).
 *
 * One row per extra, named by its index, with an explicit row count so the
 * reader never guesses where the list ends. A row whose name is emptied is
 * removed. Prices are read in the venue's own currency by the parser printed
 * prices use; a box that cannot be read is a field error on that box.
 */

import {
  fieldErrorsFromZod,
  parsePrintedPrice,
  VenueExtrasWriteSchema,
  type FieldError,
  type VenueExtrasWrite,
} from '@jeiger/contracts';

export const EXTRA_COUNT = 'extraCount';

export const EXTRA_CONTROL = {
  id: (row: number) => `extra.${String(row)}.id`,
  name: (row: number) => `extra.${String(row)}.name`,
  charge: (row: number) => `extra.${String(row)}.charge`,
  price: (row: number) => `extra.${String(row)}.price`,
  persons: (row: number) => `extra.${String(row)}.persons`,
  stock: (row: number) => `extra.${String(row)}.stock`,
  active: (row: number) => `extra.${String(row)}.active`,
} as const;

export type VenueExtrasRead =
  | { readonly ok: true; readonly write: VenueExtrasWrite }
  | { readonly ok: false; readonly fieldErrors: FieldError[] };

const text = (form: FormData, name: string): string => String(form.get(name) ?? '').trim();

/** One sentence per box, in place of zod's. */
const SENTENCES: Readonly<Record<string, string>> = {
  name: 'Name the extra in up to 60 characters.',
  charge: 'Choose how the extra is charged.',
  price: 'Write the price as it would be printed, for example 800.00.',
  persons: 'Say how many people one item serves (1 to 8).',
  stock: 'Write how many exist (0 to 999), or leave it empty when they are not counted.',
};

/** Read the extras form, prices in `currency` (null: the venue states none). */
export function parseVenueExtrasForm(form: FormData, currency: string | null): VenueExtrasRead {
  const count = Math.min(50, Math.max(0, Number(text(form, EXTRA_COUNT)) || 0));
  const problems: FieldError[] = [];
  const rows: number[] = [];
  const extras: unknown[] = [];
  for (let row = 0; row < count; row += 1) {
    const name = text(form, EXTRA_CONTROL.name(row));
    if (name === '') continue;
    const charge = text(form, EXTRA_CONTROL.charge(row));
    const rawPrice = text(form, EXTRA_CONTROL.price(row));
    let priceMinor: number | null = 0;
    if (rawPrice !== '') {
      priceMinor = currency === null ? null : parsePrintedPrice(rawPrice, currency);
      if (priceMinor === null) {
        problems.push({
          path: EXTRA_CONTROL.price(row),
          code: currency === null ? 'no_currency' : 'invalid',
          message:
            currency === null
              ? 'Set the venue’s pricing currency above before pricing an extra.'
              : (SENTENCES['price'] ?? ''),
        });
      }
    }
    const rawPersons = text(form, EXTRA_CONTROL.persons(row));
    const rawStock = text(form, EXTRA_CONTROL.stock(row));
    const id = text(form, EXTRA_CONTROL.id(row));
    rows.push(row);
    extras.push({
      ...(id === '' ? {} : { id }),
      name,
      charge,
      priceMinor: priceMinor ?? 0,
      personsPerItem:
        charge === 'per_person' ? (rawPersons === '' ? Number.NaN : Number(rawPersons)) : null,
      stock: rawStock === '' ? null : Number(rawStock),
      active: form.get(EXTRA_CONTROL.active(row)) === 'on',
    });
  }
  const parsed = VenueExtrasWriteSchema.safeParse({ extras });
  if (!parsed.success) {
    for (const error of fieldErrorsFromZod(parsed.error)) {
      const [, index, field] = error.path.split('.');
      const row = rows[Number(index)];
      const box = BOX_OF[field ?? ''];
      const control = row === undefined || box === undefined ? null : controlOf(row, box);
      if (control === null || box === undefined) {
        problems.push({ path: EXTRA_COUNT, code: error.code, message: error.message });
        continue;
      }
      if (problems.some((problem) => problem.path === control)) continue;
      problems.push({ path: control, code: error.code, message: SENTENCES[box] ?? error.message });
    }
  }
  if (problems.length > 0 || !parsed.success) return { ok: false, fieldErrors: problems };
  return { ok: true, write: parsed.data };
}

/** The box a schema field is typed in. */
const BOX_OF: Readonly<Record<string, keyof typeof SENTENCES_KEYS>> = {
  name: 'name',
  charge: 'charge',
  priceMinor: 'price',
  personsPerItem: 'persons',
  stock: 'stock',
};

const SENTENCES_KEYS = { name: 0, charge: 0, price: 0, persons: 0, stock: 0 } as const;

function controlOf(row: number, box: keyof typeof SENTENCES_KEYS): string {
  return EXTRA_CONTROL[box](row);
}
