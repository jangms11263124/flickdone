import { ConfigService } from '@nestjs/config';
import {
  intakeExtraction,
  intakeInput,
} from '../../test/support/intake.fixture';
import { validateEnv, type Env } from '../config/env';
import { QwenIntakeProvider } from './qwen-intake.provider';

function provider(
  enable = '1',
  maxCalls = '80',
  mode = 'cumulative',
  extra: Record<string, string> = {},
) {
  const config = validateEnv({
    ...extra,
    DATABASE_URL: 'postgresql://test:test@127.0.0.1:1/test',
    JWT_SECRET: 'x'.repeat(32),
    QWEN_BASE_URL: 'https://model.invalid/v1',
    QWEN_API_KEY: 'fake-test-key',
    AI_MVP_ENABLE_MODEL: enable,
    AI_MVP_MAX_MODEL_CALLS: maxCalls,
    AI_MODEL_CALL_LIMIT_MODE: mode,
  });
  return new QwenIntakeProvider(new ConfigService<Env, true>(config));
}

describe('Qwen HTTP 계약 (fetch 대체, 실제 서버 호출 없음)', () => {
  afterEach(() => jest.restoreAllMocks());
  it('누적 제한 해제 모드는 80회 후에도 전송하며 실패한 요청의 재시도도 허용한다', async () => {
    const fakeFetch = jest.spyOn(globalThis, 'fetch').mockImplementation(() => {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [{ finish_reason: 'stop', message: { content: '{}' } }],
          }),
        ),
      );
    });
    const transport = provider('1', '80', 'unlimited');
    for (let i = 0; i < 81; i++) await transport.complete(intakeInput(), []);
    expect(fakeFetch).toHaveBeenCalledTimes(81);
    fakeFetch.mockRejectedValueOnce(new Error('transport failed'));
    await expect(transport.complete(intakeInput(), [])).rejects.toThrow();
    await transport.complete(intakeInput(), ['MODEL_OUTPUT_OR_CALL_FAILED']);
    expect(fakeFetch).toHaveBeenCalledTimes(83);
  });
  it('DB 활성 코드로 JSON Schema를 보내고 r5 입력과 날짜·현재 옵션을 전달한다', async () => {
    const fakeFetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          model: 'fake-model',
          choices: [
            {
              finish_reason: 'stop',
              message: { content: JSON.stringify(intakeExtraction()) },
            },
          ],
        }),
      ),
    );
    const input = intakeInput();
    input.materials.push({
      code: 'NEW_RESIN',
      name: '신규 재질',
      layerHeightsMm: [0.1],
      allowedFinishCodes: [],
    });
    const result = await provider().complete(input, []);
    expect(result.model).toBe('fake-model');
    const init = fakeFetch.mock.calls[0]?.[1];
    if (typeof init?.body !== 'string')
      throw new Error('Expected JSON request body');
    const body: unknown = JSON.parse(init.body);
    expect(JSON.stringify(body)).toContain('NEW_RESIN');
    expect(JSON.stringify(body)).toContain('ITEM-1');
    expect(JSON.stringify(body)).toContain('현재 저장 옵션을 우선한다');
    expect(JSON.stringify(body)).toContain('2026-10-26');
    expect(body).toMatchObject({
      temperature: 0,
      response_format: { type: 'json_schema' },
      chat_template_kwargs: { enable_thinking: false },
    });
    expect(init?.redirect).toBe('error');
  });
  it('실제 호출 비활성화 설정이면 fetch를 호출하지 않는다', async () => {
    const fakeFetch = jest.spyOn(globalThis, 'fetch');
    await expect(provider('0').complete(intakeInput(), [])).rejects.toThrow(
      'MODEL_DISABLED',
    );
    expect(fakeFetch).not.toHaveBeenCalled();
  });
  it('프로세스 호출 상한은 재시도에도 적용된다', async () => {
    const fakeFetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: '{}' } }],
        }),
      ),
    );
    const transport = provider('1', '1');
    await transport.complete(intakeInput(), []);
    await expect(
      transport.complete(intakeInput(), ['SCHEMA_INVALID']),
    ).rejects.toThrow('MODEL_CALL_LIMIT');
    expect(fakeFetch).toHaveBeenCalledTimes(1);
  });
  it('제한 시간 기본값은 60초다 (QA-001)', () => {
    const config = validateEnv({
      DATABASE_URL: 'postgresql://test:test@127.0.0.1:1/test',
      JWT_SECRET: 'x'.repeat(32),
    });
    expect(config.AI_MVP_MODEL_TIMEOUT_MS).toBe(60000);
  });
  it('제한 시간에 끊긴 호출은 MODEL_TIMEOUT으로 알린다 (QA-001)', async () => {
    jest.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      const signal = init!.signal!;
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason as Error));
      });
    });
    const transport = provider('1', '80', 'cumulative', {
      AI_MVP_MODEL_TIMEOUT_MS: '100',
    });
    await expect(transport.complete(intakeInput(), [])).rejects.toThrow(
      'MODEL_TIMEOUT',
    );
  });
  it('서버 오류 본문의 접속 정보나 인증값을 예외에 포함하지 않는다', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('Bearer fake-test-key private server detail', {
        status: 500,
      }),
    );
    await expect(provider().complete(intakeInput(), [])).rejects.toThrow(
      'MODEL_HTTP_FAILED',
    );
  });
});
