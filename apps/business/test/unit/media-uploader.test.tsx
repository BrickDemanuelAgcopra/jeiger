/**
 * A refused upload says why (TASK-274 · `MED-1`).
 *
 * NGINX answered a phone photo over 1 MiB with an HTML 413 before the API saw
 * it; `response.json()` threw and the product editor said "Something went
 * wrong". These pin that a non-JSON answer is read as no envelope, that a 413
 * without one is worded as a size refusal, and that the API's own message
 * still wins when there is one.
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/en.json';
import esMessages from '../../messages/es.json';
import { MediaUploader, uploadPayloadOf } from '@/components/media/media-uploader';

const NGINX_413 =
  '<html>\r\n<head><title>413 Request Entity Too Large</title></head>\r\n<body></body></html>';

function upload(response: Response): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response),
  );
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <MediaUploader ownerType="product" ownerId="p1" label="Add a photo" onUploaded={() => {}} />
    </NextIntlClientProvider>,
  );
  fireEvent.change(screen.getByLabelText('Add a photo'), {
    target: { files: [new File([new Uint8Array(8)], 'photo.jpg', { type: 'image/jpeg' })] },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('uploadPayloadOf', () => {
  it('reads an HTML page as no envelope', async () => {
    expect(await uploadPayloadOf(new Response(NGINX_413, { status: 413 }))).toEqual({});
  });

  it('reads the API envelope', async () => {
    const body = JSON.stringify({ code: 'validation_failed', message: 'Not an image.' });
    expect(await uploadPayloadOf(new Response(body, { status: 422 }))).toMatchObject({
      message: 'Not an image.',
    });
  });
});

describe('MediaUploader', () => {
  it('says the file is too large when the ingress refuses it', async () => {
    upload(new Response(NGINX_413, { status: 413, headers: { 'content-type': 'text/html' } }));
    expect(await screen.findByRole('alert')).toHaveTextContent(messages.errors.fileTooLarge);
  });

  it("keeps the API's own reason", async () => {
    upload(
      new Response(JSON.stringify({ message: 'That file is not an image.' }), { status: 422 }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('That file is not an image.');
  });

  it('has the sentence in Spanish', () => {
    expect(esMessages.errors.fileTooLarge.length).toBeGreaterThan(0);
  });
});
