import type { Db } from '../db/drizzle.module';
import type { ObjectStorage } from '../storage/object-storage';
import { SPEC_PROMPT_VERSION, SpecReadError } from './spec-document';
import { renderSpec } from './spec-renderer';
import { SpecReaderService } from './spec-reader.service';
import { SpecTranscriber } from './spec-transcriber';

jest.mock('./spec-renderer', () => ({ renderSpec: jest.fn() }));

const IMAGES = [
  { page: 1, dataUrl: 'data:image/png;base64,AA' },
  { page: 2, dataUrl: 'data:image/png;base64,BB' },
];
const TWO_PAGES = '===PAGE_1===\n첫 쪽\n===PAGE_2===\n둘째 쪽';
const FILE = { id: 'file-1', storageKey: 'files/spec.pdf', sizeBytes: 100 };

/** 사양서 읽기 서비스 (특성 시험: 외부 호출 없이 저장소·전사·기록을 가짜로 둔다) */
function setup(cachedRows: unknown[] = []) {
  const logs: Record<string, unknown>[] = [];
  const insertValues = jest.fn((row: Record<string, unknown>) => {
    logs.push(row);
    return Promise.resolve();
  });
  const limit = jest.fn(() => Promise.resolve(cachedRows));
  const chain = {
    from: () => chain,
    where: () => chain,
    orderBy: () => ({ limit }),
  };
  const db = {
    select: () => chain,
    insert: () => ({ values: insertValues }),
  } as unknown as Db;
  const read = jest.fn<Promise<Buffer | null>, [string, number]>(() =>
    Promise.resolve(Buffer.from('%PDF')),
  );
  const storage = { read } as unknown as ObjectStorage;
  const transcribe = jest.fn<
    ReturnType<SpecTranscriber['transcribe']>,
    Parameters<SpecTranscriber['transcribe']>
  >();
  const transcriber = { transcribe } satisfies SpecTranscriber;
  jest.mocked(renderSpec).mockResolvedValue(IMAGES);
  const service = new SpecReaderService(db, storage, transcriber);
  return { service, logs, insertValues, read, transcribe };
}
const reply = (rawOutput: string, latencyMs = 5) =>
  Promise.resolve({ rawOutput, model: 'ocr', latencyMs });

describe('SpecReaderService.read (특성 시험)', () => {
  beforeEach(() => jest.mocked(renderSpec).mockReset());

  it('성공한 전사가 저장돼 있으면 저장소·모델을 부르지 않는다', async () => {
    const { service, read, transcribe } = setup([
      { result: { pages: [{ page: 1, text: '저장한 글' }] } },
    ]);
    await expect(service.read('quote-1', FILE)).resolves.toEqual({
      status: 'READ',
      pages: [{ page: 1, text: '저장한 글' }],
    });
    expect(read).not.toHaveBeenCalled();
    expect(transcribe).not.toHaveBeenCalled();
  });

  it.each([
    ['저장 키 없음', { ...FILE, storageKey: null }, null, 'SPEC_UNREADABLE'],
    [
      '파일 크기 초과',
      { ...FILE, sizeBytes: 20 * 1024 * 1024 + 1 },
      null,
      'SPEC_TOO_LARGE',
    ],
    ['저장소에 없음', FILE, 'missing', 'SPEC_UNREADABLE'],
    ['저장소 크기 초과', FILE, new Error('OBJECT_TOO_LARGE'), 'SPEC_TOO_LARGE'],
    [
      '저장소 장애',
      FILE,
      Object.assign(new Error('x'), { name: 'StorageUnavailableError' }),
      'STORAGE_UNAVAILABLE',
    ],
    ['알 수 없는 오류', FILE, new Error('secret url'), 'SPEC_READ_FAILED'],
    [
      '변환 실패',
      FILE,
      new SpecReadError('SPEC_UNSUPPORTED_FORMAT'),
      'SPEC_UNSUPPORTED_FORMAT',
    ],
  ] as const)(
    '이미지 변환 전 실패(%s)는 한 번 기록하고 읽지 못함으로 끝낸다',
    async (_name, file, storageResult, reason) => {
      const { service, logs, read, transcribe } = setup();
      if (storageResult === 'missing') read.mockResolvedValueOnce(null);
      else if (storageResult instanceof SpecReadError)
        jest.mocked(renderSpec).mockRejectedValueOnce(storageResult);
      else if (storageResult) read.mockRejectedValueOnce(storageResult);
      await expect(service.read('quote-1', file)).resolves.toEqual({
        status: 'UNREAD',
        reason,
      });
      expect(transcribe).not.toHaveBeenCalled();
      expect(logs).toEqual([
        expect.objectContaining({
          kind: 'SPEC_READ',
          quoteId: 'quote-1',
          inputFileId: 'file-1',
          attemptNo: 1,
          inputText: '[사양서, 이미지 변환 전 실패]',
          rawOutput: null,
          result: null,
          schemaValid: false,
          model: null,
          promptVersion: SPEC_PROMPT_VERSION,
          latencyMs: null,
          error: reason,
        }),
      ]);
    },
  );

  it('첫 전사가 성공하면 쪽별 글을 기록하고 돌려준다', async () => {
    const { service, logs, read, transcribe } = setup();
    transcribe.mockImplementationOnce(() => reply(TWO_PAGES));
    const pages = [
      { page: 1, text: '첫 쪽' },
      { page: 2, text: '둘째 쪽' },
    ];
    await expect(service.read('quote-1', FILE)).resolves.toEqual({
      status: 'READ',
      pages,
    });
    expect(read).toHaveBeenCalledWith('files/spec.pdf', 20 * 1024 * 1024);
    expect(transcribe).toHaveBeenCalledWith(IMAGES, []);
    expect(logs).toEqual([
      expect.objectContaining({
        attemptNo: 1,
        inputText: '[사양서 2쪽, 이미지·URL 로그 제외]',
        rawOutput: TWO_PAGES,
        result: { pages },
        schemaValid: true,
        model: 'ocr',
        latencyMs: 5,
        error: null,
      }),
    ]);
  });

  it('쪽 구분이 틀리면 구분선 안내로 한 번 더 부른다', async () => {
    const { service, logs, transcribe } = setup();
    transcribe
      .mockImplementationOnce(() => reply('구분 없음', 3))
      .mockImplementationOnce(() => reply(TWO_PAGES));
    await expect(service.read('quote-1', FILE)).resolves.toMatchObject({
      status: 'READ',
    });
    expect(transcribe).toHaveBeenNthCalledWith(2, IMAGES, [
      '보낸 2쪽을 ===PAGE_n=== 구분선으로 모두 전사하지 않음',
    ]);
    expect(logs).toEqual([
      expect.objectContaining({
        attemptNo: 1,
        rawOutput: '구분 없음',
        schemaValid: false,
        model: 'ocr',
        latencyMs: 3,
        error: 'SPEC_PAGE_MISMATCH',
      }),
      expect.objectContaining({ attemptNo: 2, schemaValid: true }),
    ]);
  });

  it('모델 서버 오류는 코드를 넘겨 한 번 더 부르고, 두 번 모두 실패하면 쪽 불일치로 끝난다', async () => {
    const { service, logs, transcribe } = setup();
    transcribe.mockRejectedValue(new Error('MODEL_HTTP_FAILED'));
    await expect(service.read('quote-1', FILE)).resolves.toEqual({
      status: 'UNREAD',
      reason: 'SPEC_PAGE_MISMATCH',
    });
    expect(transcribe).toHaveBeenCalledTimes(2);
    expect(transcribe).toHaveBeenNthCalledWith(2, IMAGES, [
      'MODEL_HTTP_FAILED',
    ]);
    expect(logs.map((log) => [log.attemptNo, log.error, log.model])).toEqual([
      [1, 'MODEL_HTTP_FAILED', 'unavailable'],
      [2, 'MODEL_HTTP_FAILED', 'unavailable'],
    ]);
    for (const log of logs) {
      expect(log.rawOutput).toBe('');
      expect(typeof log.latencyMs).toBe('number');
    }
  });

  it.each([
    [new Error('MODEL_DISABLED'), 'MODEL_DISABLED'],
    [new Error('Bearer secret'), 'SPEC_READ_FAILED'],
  ])('다른 실패는 다시 부르지 않는다 (%s)', async (error, reason) => {
    const { service, logs, transcribe } = setup();
    transcribe.mockRejectedValue(error);
    await expect(service.read('quote-1', FILE)).resolves.toEqual({
      status: 'UNREAD',
      reason,
    });
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(logs).toEqual([
      expect.objectContaining({ attemptNo: 1, error: reason }),
    ]);
  });

  it('기록 저장이 실패해도 읽은 결과를 돌려준다', async () => {
    const { service, insertValues, transcribe } = setup();
    insertValues.mockRejectedValue(new Error('db down'));
    transcribe.mockImplementationOnce(() => reply(TWO_PAGES));
    await expect(service.read('quote-1', FILE)).resolves.toMatchObject({
      status: 'READ',
    });
  });
});
