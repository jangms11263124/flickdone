import { ConfigService } from '@nestjs/config';
import { validateEnv, type Env } from '../config/env';
import { QwenSpecTranscriber } from './spec-transcriber';

const images = [{ page: 1, dataUrl: 'data:image/png;base64,dGVzdA==' }];
function provider(mode = 'cumulative', maxCalls = '80', enabled = '1') {
  return new QwenSpecTranscriber(
    new ConfigService<Env, true>(
      validateEnv({
        DATABASE_URL: 'postgresql://test:test@127.0.0.1:1/test',
        JWT_SECRET: 'x'.repeat(32),
        QWEN_BASE_URL: 'https://model.invalid/v1',
        QWEN_API_KEY: 'test-key',
        AI_MVP_ENABLE_MODEL: enabled,
        AI_MODEL_CALL_LIMIT_MODE: mode,
        AI_MVP_MAX_MODEL_CALLS: maxCalls,
      }),
    ),
  );
}
function reply() {
  return new Response(
    JSON.stringify({
      choices: [
        {
          finish_reason: 'stop',
          message: { content: '===PAGE_1===\n시험' },
        },
      ],
    }),
  );
}
describe('사양서 전사의 누적 호출 모드 (fetch 대체)', () => {
  afterEach(() => jest.restoreAllMocks());
  it('기본 모드는 80회에서 막고 재시도에도 같은 상한을 적용한다', async () => {
    const fetch = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(reply()));
    const transport = provider();
    for (let i = 0; i < 80; i++) await transport.transcribe(images, []);
    await expect(transport.transcribe(images, ['RETRY'])).rejects.toThrow(
      'MODEL_CALL_LIMIT',
    );
    expect(fetch).toHaveBeenCalledTimes(80);
  });
  it('unlimited는 81번째와 전송 실패 후 재시도를 허용한다', async () => {
    const fetch = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(reply()));
    const transport = provider('unlimited');
    for (let i = 0; i < 81; i++) await transport.transcribe(images, []);
    fetch.mockRejectedValueOnce(new Error('transport failed'));
    await expect(transport.transcribe(images, [])).rejects.toThrow();
    await transport.transcribe(images, ['RETRY']);
    expect(fetch).toHaveBeenCalledTimes(83);
  });
  it.each(['cumulative', 'unlimited'])(
    '%s 모드에서도 비활성화 설정을 지킨다',
    async (mode) => {
      const fetch = jest.spyOn(globalThis, 'fetch');
      await expect(
        provider(mode, '80', '0').transcribe(images, []),
      ).rejects.toThrow('MODEL_DISABLED');
      expect(fetch).not.toHaveBeenCalled();
    },
  );
});
