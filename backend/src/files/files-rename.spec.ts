import { HttpStatus } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthKeys } from '../auth/auth-crypto';
import type { RateLimitService } from '../auth/rate-limit.service';
import { ApiError } from '../common/api-error';
import type { Db } from '../db/drizzle.module';
import type { ObjectStorage } from '../storage/object-storage';
import { lockFileActor, type FileActors } from './file-actor';
import { fileResponseSchema } from './files.schema';
import { FilesService } from './files.service';

jest.mock('./file-actor', () => {
  const actual: Record<string, unknown> = jest.requireActual('./file-actor');
  return { ...actual, lockFileActor: jest.fn() };
});

describe('PATCH /files/{fileId} 이름 바꾸기', () => {
  type Options = {
    kind?: string;
    format?: string;
    owned?: boolean;
    deletedAt?: Date | null;
    purgedAt?: Date | null;
    // 고객 확인 결과 (운영자·관리자면 403으로 거절된 Promise)
    customer?: () => Promise<unknown>;
  };
  const customerActor = () =>
    Promise.resolve({
      kind: 'USER',
      id: 'owner-id',
      role: 'CUSTOMER',
      tokenVersion: 0,
    });

  function setup({
    kind = 'MODEL',
    format = 'STL',
    owned = true,
    deletedAt = null,
    purgedAt = null,
    customer = customerActor,
  }: Options = {}) {
    const file = {
      id: 'file-id',
      publicId: 'fil_rename',
      ownerId: 'owner-id',
      guestSessionId: null,
      kind,
      format,
      originalName: `old.${format.toLowerCase()}`,
      sizeBytes: 10,
      unit: 'MM',
      status: 'UPLOADED',
      rejectReason: null,
      storageKey: 'files/old',
      createdAt: new Date('2026-11-15T00:00:00Z'),
      deletedAt,
      purgedAt,
      currentAnalysisJobId: null,
    };
    const saved: { originalName?: string } = {};
    const forUpdate = jest.fn().mockResolvedValue(owned ? [file] : []);
    const set = jest.fn((values: { originalName: string }) => {
      Object.assign(saved, values);
      return { where: jest.fn().mockResolvedValue(undefined) };
    });
    const tx = {
      select: () => ({
        from: () => ({ where: () => ({ for: forUpdate }) }),
      }),
      update: () => ({ set }),
    };
    const transaction = jest.fn((run: (t: typeof tx) => Promise<unknown>) =>
      run(tx),
    );
    const db = {
      transaction,
      // 커밋 뒤 다시 읽기
      select: () => ({
        from: () => ({
          leftJoin: () => ({
            where: jest
              .fn()
              .mockImplementation(() =>
                Promise.resolve([{ file: { ...file, ...saved }, job: null }]),
              ),
          }),
        }),
      }),
    } as unknown as Db;
    const actors = {
      customer: jest.fn(customer),
    } as unknown as FileActors;
    const service = new FilesService(
      db,
      actors,
      {} as ObjectStorage,
      {} as RateLimitService,
      {} as AuthKeys,
    );
    return { service, set, transaction };
  }

  const rename = (service: FilesService, body: unknown) =>
    service.rename({} as Request, 'fil_rename', body);

  beforeEach(() => jest.mocked(lockFileActor).mockClear());

  it('줄기에 파일 형식의 확장자를 붙여 저장하고 파일 응답을 돌려준다', async () => {
    const { service, set } = setup();
    const response = fileResponseSchema.parse(
      await rename(service, { name: '  내 고양이 피규어  ' }),
    );
    expect(set).toHaveBeenCalledWith({ originalName: '내 고양이 피규어.stl' });
    expect(response).toMatchObject({
      fileId: 'fil_rename',
      fileName: '내 고양이 피규어.stl',
    });
    expect(lockFileActor).toHaveBeenCalled();
  });

  it('보낸 확장자가 아니라 업로드 때 정한 형식의 확장자를 붙인다', async () => {
    const { service, set } = setup({ format: 'OBJ' });
    await rename(service, { name: 'bracket.STL' });
    expect(set).toHaveBeenCalledWith({ originalName: 'bracket.obj' });
  });

  it.each([
    ['남의 파일·없는 파일', { owned: false }],
    ['사양서', { kind: 'SPEC_DOC', format: 'PDF' }],
  ])('%s은 404이고 이름을 바꾸지 않는다', async (_, options) => {
    const { service, set } = setup(options);
    await expect(rename(service, { name: 'x' })).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
      code: 'NOT_FOUND',
    });
    expect(set).not.toHaveBeenCalled();
  });

  it.each([
    ['삭제', { deletedAt: new Date() }],
    ['정리', { deletedAt: new Date(), purgedAt: new Date() }],
  ])('%s된 파일은 410 FILE_DELETED', async (_, options) => {
    const { service, set } = setup(options);
    await expect(rename(service, { name: 'x' })).rejects.toMatchObject({
      status: HttpStatus.GONE,
      code: 'FILE_DELETED',
    });
    expect(set).not.toHaveBeenCalled();
  });

  it('본문이 틀리면 400 VALIDATION_FAILED (소유 확인 404 다음)', async () => {
    const { service, set } = setup();
    await expect(rename(service, { name: 'a/b' })).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      code: 'VALIDATION_FAILED',
    });
    expect(set).not.toHaveBeenCalled();

    const other = setup({ owned: false });
    await expect(rename(other.service, { name: '' })).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
    });
  });

  it('고객이 아니면(운영자·관리자) DB를 건드리지 않고 거절한다', async () => {
    const forbidden = new ApiError(
      HttpStatus.FORBIDDEN,
      'FORBIDDEN',
      '고객만 요청할 수 있습니다',
    );
    const { service, transaction } = setup({
      customer: () => Promise.reject(forbidden),
    });
    await expect(rename(service, { name: 'x' })).rejects.toBe(forbidden);
    expect(transaction).not.toHaveBeenCalled();
  });
});
