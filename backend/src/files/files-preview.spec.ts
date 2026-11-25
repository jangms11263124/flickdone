import type { Request } from 'express';
import type { AuthKeys } from '../auth/auth-crypto';
import type { RateLimitService } from '../auth/rate-limit.service';
import type { Db } from '../db/drizzle.module';
import { analysisJobs, modelJobs, uploadedFiles } from '../db/schema';
import type { ObjectStorage } from '../storage/object-storage';
import type { FileActors } from './file-actor';
import { downloadUrlResponseSchema } from './files.schema';
import { FilesService } from './files.service';

function setup({
  result = true,
  preview = false,
  kind = 'MODEL',
  visible = true,
  uploadKey = 'uploads/model.stl',
  role = 'CUSTOMER',
} = {}) {
  const file = {
    id: 'file-id',
    publicId: 'fil_preview',
    kind,
    format: 'STL',
    originalName: 'model.stl',
    storageKey: 'files/model.stl',
    uploadKey,
    deletedAt: null,
  };
  const resultWhere = jest.fn().mockReturnValue({
    limit: jest.fn().mockResolvedValue(result ? [{ id: 'job-id' }] : []),
  });
  // 최신 분석의 미리보기 조회: innerJoin → where → orderBy → limit
  const previewOrder = {
    orderBy: () => ({
      limit: jest
        .fn()
        .mockResolvedValue(
          preview
            ? [{ mesh: { previewStorageKey: 'analyses/preview.stl' } }]
            : [],
        ),
    }),
  };
  const from = jest.fn((table: unknown) => {
    if (table === uploadedFiles) {
      return {
        leftJoin: () => ({
          where: jest.fn().mockResolvedValue(visible ? [{ file }] : []),
        }),
      };
    }
    if (table === modelJobs) return { where: resultWhere };
    if (table === analysisJobs) {
      return { innerJoin: () => ({ where: () => previewOrder }) };
    }
    throw new Error('Unexpected table');
  });
  const db = { select: () => ({ from }) } as unknown as Db;
  const actors = {
    resolve: jest.fn().mockResolvedValue({
      kind: 'USER',
      id: 'owner-id',
      role,
      tokenVersion: 0,
    }),
  } as unknown as FileActors;
  const storage = {
    presignGet: jest
      .fn()
      .mockResolvedValue('https://storage.example/model.stl'),
  };
  const service = new FilesService(
    db,
    actors,
    storage as unknown as ObjectStorage,
    {} as RateLimitService,
    {} as AuthKeys,
  );
  return { service, storage, resultWhere };
}

describe('파일 미리보기 좌표계', () => {
  it.each([false, true])(
    '등록한 제작 결과는 분석 미리보기 유무(%s)와 관계없이 Z-up이다',
    async (preview) => {
      const { service, storage } = setup({ preview });
      const response = downloadUrlResponseSchema.parse(
        await service.downloadUrl({} as Request, 'fil_preview', {
          purpose: 'PREVIEW',
        }),
      );
      expect(response).toMatchObject({
        source: preview ? 'PREVIEW' : 'ORIGINAL',
        upAxis: 'Z',
      });
      expect(storage.presignGet).toHaveBeenCalledWith(
        preview ? 'analyses/preview.stl' : 'files/model.stl',
        expect.any(Object),
      );
    },
  );

  it('일반 업로드 파일은 기존 표시 방향을 유지한다', async () => {
    const { service } = setup({ result: false });
    const response = await service.downloadUrl({} as Request, 'fil_preview', {
      purpose: 'PREVIEW',
    });
    expect(response).not.toHaveProperty('upAxis');
  });

  it.each([{}, { purpose: 'PREVIEW', kind: 'SPEC_DOC' }])(
    '원본 다운로드·사양서 조회는 제작 결과 출처를 조회하지 않는다: %j',
    async ({ purpose, kind }) => {
      const { service, resultWhere } = setup({ kind });
      const response = await service.downloadUrl({} as Request, 'fil_preview', {
        ...(purpose && { purpose }),
      });
      expect(response).not.toHaveProperty('upAxis');
      expect(resultWhere).not.toHaveBeenCalled();
    },
  );

  it.each([
    [{ purpose: 'PREVIEW' }, 300],
    [{}, 3600],
  ])(
    '미리보기는 5분, 원본 내려받기는 1시간짜리 주소를 준다(5차 QA 24번): %j',
    async (query, seconds) => {
      const { service, storage } = setup({});
      const before = Date.now();
      const response = downloadUrlResponseSchema.parse(
        await service.downloadUrl({} as Request, 'fil_preview', query),
      );
      expect(storage.presignGet).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ expiresInSeconds: seconds }),
      );
      const left = Date.parse(response.expiresAt) - before;
      expect(left).toBeGreaterThanOrEqual(seconds * 1000 - 1000);
      expect(left).toBeLessThanOrEqual(seconds * 1000 + 1000);
    },
  );

  it('조회할 수 없는 파일은 축 정보나 서명 주소를 반환하지 않는다', async () => {
    const { service, storage, resultWhere } = setup({ visible: false });
    await expect(
      service.downloadUrl({} as Request, 'fil_preview', { purpose: 'PREVIEW' }),
    ).rejects.toMatchObject({ status: 404 });
    expect(resultWhere).not.toHaveBeenCalled();
    expect(storage.presignGet).not.toHaveBeenCalled();
  });

  describe('고객 원본 받기는 직접 올린 파일만 (S15P31D110-452)', () => {
    // 말로 만들기 결과 · 시연 결과 · 작품 견적 복사본 · 작품 기부 견적용 복사본
    const generated = [
      'model-jobs/mjb_1/a1b2/result.stl',
      'master-mode-result:model-jobs/mjb_1/a1b2/result.stl',
      'exhibits/0123456789abcdef0123456789abcdef.stl',
      'exhibit-estimate:exhibits/0123456789abcdef0123456789abcdef.obj',
    ];

    it.each(generated)(
      '고객: %s의 원본은 403, 서명 주소를 만들지 않는다',
      async (uploadKey) => {
        const { service, storage } = setup({ uploadKey });
        await expect(
          service.downloadUrl({} as Request, 'fil_preview', {}),
        ).rejects.toMatchObject({
          status: 403,
          code: 'FILE_DOWNLOAD_NOT_ALLOWED',
        });
        expect(storage.presignGet).not.toHaveBeenCalled();
      },
    );

    it.each(['OPERATOR', 'ADMIN'])(
      '%s는 그대로 원본을 받는다',
      async (role) => {
        const { service } = setup({ uploadKey: generated[0], role });
        await expect(
          service.downloadUrl({} as Request, 'fil_preview', {}),
        ).resolves.toMatchObject({ source: 'ORIGINAL' });
      },
    );

    it('뷰어용 PREVIEW는 막지 않는다', async () => {
      const { service } = setup({ uploadKey: generated[0] });
      await expect(
        service.downloadUrl({} as Request, 'fil_preview', {
          purpose: 'PREVIEW',
        }),
      ).resolves.toMatchObject({ upAxis: 'Z' });
    });
  });
});
