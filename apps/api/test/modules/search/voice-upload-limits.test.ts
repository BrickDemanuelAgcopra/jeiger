/**
 * `POST /search/voice` bounds the upload before it is buffered (TASK-109a2,
 * ASVS 12.1.1).
 *
 * `SearchModule` registers no `MulterModule`, so the route's
 * `FileInterceptor('audio')` used multer's defaults: memory storage and no size
 * limit. `search.voice.maxBytes` was checked by the service, after the whole
 * body was already in memory. The interceptor now carries limits of its own:
 * one file, no larger than the ceiling the config itself cannot exceed.
 */

import {
  Controller,
  HttpCode,
  type INestApplication,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { SEARCH_VOICE_MAX_BYTES_CEILING, SearchVoiceSchema } from '@jeiger/contracts';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  SearchController,
  VOICE_UPLOAD_OPTIONS,
} from '../../../src/modules/search/search.controller.js';

interface MulterBacked {
  readonly multer: { readonly limits?: { readonly fileSize?: number; readonly files?: number } };
}

describe('the voice-search upload limit', () => {
  it('is on the route itself: one file, no larger than the config can ever allow', () => {
    const interceptors = Reflect.getMetadata(
      '__interceptors__',
      SearchController.prototype.voiceSearch,
    ) as (new () => MulterBacked)[];
    expect(interceptors).toHaveLength(1);

    const limits = new interceptors[0]!().multer.limits;
    expect(limits?.fileSize).toBe(SEARCH_VOICE_MAX_BYTES_CEILING);
    expect(limits?.files).toBe(1);
  });

  it('is the ceiling `search.voice.maxBytes` cannot exceed', () => {
    const at = { enabled: true, timeoutMs: 15_000, language: null };
    expect(
      SearchVoiceSchema.safeParse({ ...at, maxBytes: SEARCH_VOICE_MAX_BYTES_CEILING }).success,
    ).toBe(true);
    expect(
      SearchVoiceSchema.safeParse({ ...at, maxBytes: SEARCH_VOICE_MAX_BYTES_CEILING + 1 }).success,
    ).toBe(false);
  });

  describe('through multer, with the route options', () => {
    @Controller('probe')
    class ProbeController {
      @Post()
      @HttpCode(200)
      @UseInterceptors(FileInterceptor('audio', VOICE_UPLOAD_OPTIONS))
      accept(@UploadedFile() file: { size: number } | undefined): { size: number | null } {
        return { size: file?.size ?? null };
      }
    }

    let app: INestApplication;

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [ProbeController],
      }).compile();
      app = moduleRef.createNestApplication({ logger: false });
      await app.init();
    });

    afterAll(async () => {
      await app.close();
    });

    it('accepts a recording at the ceiling', async () => {
      const response = await request(app.getHttpServer())
        .post('/probe')
        .attach('audio', Buffer.alloc(SEARCH_VOICE_MAX_BYTES_CEILING), 'a.webm');
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ size: SEARCH_VOICE_MAX_BYTES_CEILING });
    });

    it('refuses one byte more with 413, before the handler runs', async () => {
      const response = await request(app.getHttpServer())
        .post('/probe')
        .attach('audio', Buffer.alloc(SEARCH_VOICE_MAX_BYTES_CEILING + 1), 'a.webm');
      expect(response.status).toBe(413);
    });

    it('refuses a second file', async () => {
      const response = await request(app.getHttpServer())
        .post('/probe')
        .attach('audio', Buffer.alloc(16), 'a.webm')
        .attach('audio', Buffer.alloc(16), 'b.webm');
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    });
  });
});
