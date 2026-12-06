/**
 * A product's photos are saved on their own, the moment they change (TASK-272,
 * `BIZ-3`).
 *
 * On prod a merchant uploaded a photo on a product's page and pressed Publish.
 * The photo only rode the content form's hidden inputs, which nothing had
 * submitted, so the product went live with `images: []`. These pin the
 * photos-only write — a `PATCH` carrying `images` and nothing else, in the
 * order given, an empty list allowed — and that the content form no longer
 * writes the list at all, so its Save cannot undo a photo saved beside it.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const authorise = vi.fn(async () => ({ ok: true as const, auth: { token: 'token' } }));

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/actions/guard', () => ({ authorise }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ...actual, apiFetch };
});

const { saveProductImagesAction } = await import('@/actions/product.actions');
const { parseProductForm } = await import('@/lib/product-form');

const BUSINESS = '00000000-0000-4000-8000-0000000000b1';
const PRODUCT = '00000000-0000-4000-8000-0000000000a1';
const PHOTO_1 = '00000000-0000-4000-8000-000000000001';
const PHOTO_2 = '00000000-0000-4000-8000-000000000002';

function formWith(images: readonly string[]): FormData {
  const form = new FormData();
  form.set('businessId', BUSINESS);
  form.set('productId', PRODUCT);
  for (const id of images) form.append('images', id);
  return form;
}

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue(undefined);
});

describe('saveProductImagesAction', () => {
  it('patches the photos alone, in the order given', async () => {
    const result = await saveProductImagesAction(undefined, formWith([PHOTO_2, PHOTO_1]));

    expect(result).toEqual({ ok: true, data: { images: [PHOTO_2, PHOTO_1] } });
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PATCH',
        path: `/businesses/${BUSINESS}/products/${PRODUCT}`,
        body: { images: [PHOTO_2, PHOTO_1] },
      }),
    );
  });

  it('saves an empty list when the last photo is removed', async () => {
    await saveProductImagesAction(undefined, formWith([]));
    expect(apiFetch).toHaveBeenCalledWith(expect.objectContaining({ body: { images: [] } }));
  });

  it('refuses a list that is not media ids, or names one twice, before any request', async () => {
    const notIds = await saveProductImagesAction(undefined, formWith(['not-an-id']));
    const twice = await saveProductImagesAction(undefined, formWith([PHOTO_1, PHOTO_1]));

    expect(notIds.ok).toBe(false);
    expect(twice.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('the content form', () => {
  it('writes no photo list, so its Save leaves the saved photos alone', () => {
    const form = new FormData();
    form.set('name', 'Lechon');
    form.set('price', '200');
    expect(parseProductForm(form)).not.toHaveProperty('images');
  });
});
