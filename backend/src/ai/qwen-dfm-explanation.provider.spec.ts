import {
  QwenDfmExplanationProvider,
  type DfmModelConfig,
} from './qwen-dfm-explanation.provider';
import { DfmExplanationService } from './dfm-explanation.service';
import { ModelQueue } from './qwen-intake.provider';
import type {
  ExplanationInput,
  ExplanationRequest,
} from './dfm-explanation.types';

const config: DfmModelConfig = {
  enabled: true,
  baseUrl: 'https://model.invalid/v1',
  apiKey: 'fake-key',
  model: 'test-model',
  maxCalls: 3,
  timeoutMs: 5000,
};
const request: ExplanationRequest = {
  requestId: '11111111-1111-4111-8111-111111111111',
  snapshotHash: 'a'.repeat(64),
  checks: [
    {
      ruleCode: 'MIN_WALL',
      verdict: 'WARN',
      measured: '0.5',
      threshold: '0.6',
      unit: 'MM',
      defaultExplanation: '이 문구는 모델에 전송하지 않음',
    },
  ],
};
function modelResponse(finishReason = 'stop') {
  return new Response(
    JSON.stringify({
      model: 'test-model',
      choices: [{ finish_reason: finishReason, message: { content: '{}' } }],
    }),
  );
}

describe('113 Qwen transport (fetch replacement, no live calls)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('uses JSON Schema and sends only immutable facts and allowed codes', async () => {
    const fakeFetch = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(modelResponse());
    await new QwenDfmExplanationProvider(config).complete(
      request,
      new AbortController().signal,
    );
    const options = fakeFetch.mock.calls[0]?.[1];
    if (typeof options?.body !== 'string') throw new Error('body missing');
    const body: unknown = JSON.parse(options.body);
    expect(body).toMatchObject({
      temperature: 0,
      response_format: { type: 'json_schema' },
      chat_template_kwargs: { enable_thinking: false },
    });
    expect(options.redirect).toBe('error');
    expect(options.body).toContain('THICKEN_WALL');
    expect(options.body).not.toContain('이 문구는 모델에 전송하지 않음');
    expect(options.body).not.toContain(config.apiKey);
    expect(options.body).not.toContain('quoteRevisionItemId');
  });

  it('sends only JSON Schema keywords the Qwen server accepts (242)', async () => {
    const fakeFetch = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(modelResponse());
    await new QwenDfmExplanationProvider(config).complete(
      {
        ...request,
        checks: [
          ...request.checks,
          {
            ruleCode: 'ENCLOSED_CAVITY',
            verdict: 'WARN',
            measured: null,
            threshold: null,
            unit: null,
            defaultExplanation: '기본 문구',
          },
        ],
      },
      new AbortController().signal,
    );
    const options = fakeFetch.mock.calls[0]?.[1];
    if (typeof options?.body !== 'string') throw new Error('body missing');
    const body = JSON.parse(options.body) as {
      response_format: { json_schema: { schema: unknown } };
    };
    // 2026-11-03 실제 서버에서 받아들인 키만 허용한다. uniqueItems는 400 Unimplemented keys
    const accepted = new Set([
      'type',
      'properties',
      'required',
      'additionalProperties',
      'const',
      'enum',
      'anyOf',
      'items',
      'minItems',
      'maxItems',
    ]);
    const used = new Set<string>();
    const walk = (node: unknown) => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node || typeof node !== 'object') return;
      for (const [key, value] of Object.entries(node)) {
        used.add(key);
        // properties 아래의 이름은 필드 이름이라 키워드가 아니다
        if (key === 'properties') Object.values(value as object).forEach(walk);
        else if (key !== 'const' && key !== 'enum' && key !== 'required')
          walk(value);
      }
    };
    walk(body.response_format.json_schema.schema);
    expect([...used].filter((key) => !accepted.has(key))).toEqual([]);
    expect(used).toContain('anyOf');
  });

  it.each([
    [{ ...config, enabled: false }, 'MODEL_DISABLED'],
    [
      {
        enabled: true,
        apiKey: 'fake-key',
        model: 'test-model',
        maxCalls: 3,
        timeoutMs: 5000,
      },
      'MODEL_NOT_CONFIGURED',
    ],
    [{ ...config, baseUrl: 'file:///tmp/model' }, 'MODEL_NOT_CONFIGURED'],
    [
      { ...config, baseUrl: 'https://user:pass@model.invalid' },
      'MODEL_NOT_CONFIGURED',
    ],
    [
      { ...config, baseUrl: 'https://model.invalid/v1?key=value' },
      'MODEL_NOT_CONFIGURED',
    ],
  ] as const)(
    'blocks disabled or invalid configurations before network use',
    async (value, message) => {
      const fakeFetch = jest.spyOn(globalThis, 'fetch');
      await expect(
        new QwenDfmExplanationProvider(value).complete(
          request,
          new AbortController().signal,
        ),
      ).rejects.toThrow(message);
      expect(fakeFetch).not.toHaveBeenCalled();
    },
  );

  it('counts unsuccessful calls toward the call budget', async () => {
    const fakeFetch = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('upstream private failure'));
    const provider = new QwenDfmExplanationProvider({ ...config, maxCalls: 1 });
    await expect(
      provider.complete(request, new AbortController().signal),
    ).rejects.toThrow('MODEL_ERROR');
    await expect(
      provider.complete(request, new AbortController().signal),
    ).rejects.toThrow('MODEL_CALL_LIMIT');
    expect(fakeFetch).toHaveBeenCalledTimes(1);
  });

  it('falls back on HTTP errors without exposing body text', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response('private upstream message', { status: 503 }),
      );
    const input: ExplanationInput = {
      context: {
        quoteRevisionId: '11111111-1111-4111-8111-111111111111',
        quoteRevisionItemId: '22222222-2222-4222-8222-222222222222',
        meshAnalysisId: '33333333-3333-4333-8333-333333333333',
        materialCode: 'STD_GREY',
        policyVersion: 'v1',
      },
      checks: structuredClone(request.checks),
    };
    const result = await new DfmExplanationService(
      new QwenDfmExplanationProvider(config),
    ).start(input).completion;
    expect(result.outcome).toBe('FALLBACK');
    expect(JSON.stringify(result)).not.toContain('private upstream message');
  });

  it('does not treat truncated model output as a complete response', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(modelResponse('length'));
    await expect(
      new QwenDfmExplanationProvider(config).complete(
        request,
        new AbortController().signal,
      ),
    ).rejects.toThrow('MODEL_ERROR');
  });

  it('rejects already aborted jobs before network use', async () => {
    const fakeFetch = jest.spyOn(globalThis, 'fetch');
    const controller = new AbortController();
    controller.abort();
    await expect(
      new QwenDfmExplanationProvider(config).complete(
        request,
        controller.signal,
      ),
    ).rejects.toThrow('MODEL_TIMEOUT');
    expect(fakeFetch).not.toHaveBeenCalled();
  });

  it('limits in-flight explanations without a detached queue', async () => {
    let resolveFirst: ((response: Response) => void) | undefined;
    let resolveSecond: ((response: Response) => void) | undefined;
    const firstResponse = new Promise<Response>((resolve) => {
      resolveFirst = resolve;
    });
    const secondResponse = new Promise<Response>((resolve) => {
      resolveSecond = resolve;
    });
    const fakeFetch = jest
      .spyOn(globalThis, 'fetch')
      .mockReturnValueOnce(firstResponse)
      .mockReturnValueOnce(secondResponse);
    const provider = new QwenDfmExplanationProvider(config);
    const first = provider.complete(request, new AbortController().signal);
    const second = provider.complete(request, new AbortController().signal);
    await expect(
      provider.complete(request, new AbortController().signal),
    ).rejects.toThrow('MODEL_BUSY');
    if (!resolveFirst || !resolveSecond) throw new Error('resolver missing');
    resolveFirst(modelResponse());
    resolveSecond(modelResponse());
    const results = await Promise.allSettled([first, second]);
    expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
    fakeFetch.mockResolvedValueOnce(modelResponse());
    await expect(
      provider.complete(request, new AbortController().signal),
    ).resolves.toMatchObject({ model: 'test-model' });
    expect(fakeFetch).toHaveBeenCalledTimes(3);
  });

  it('shares the intake ModelQueue when given one: waits there and falls back when the wait expires', async () => {
    const queue = new ModelQueue(1, 50);
    let release: (() => void) | undefined;
    const held = queue.run(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const fakeFetch = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(modelResponse()));
    const provider = new QwenDfmExplanationProvider(config, queue);
    // 해석 호출이 자리를 차지하면 설명은 대기열에서 기다리다 시간이 지나면 기본 문구로 돌아간다
    await expect(
      provider.complete(request, new AbortController().signal),
    ).rejects.toThrow('MODEL_BUSY');
    expect(fakeFetch).not.toHaveBeenCalled();
    const waiting = provider.complete(request, new AbortController().signal);
    release?.();
    await held;
    await expect(waiting).resolves.toMatchObject({ model: 'test-model' });
    // 공용 대기열이 정한 수만큼은 이 인스턴스의 동시 2개 제한 없이 실행한다
    const wide = new QwenDfmExplanationProvider(
      { ...config, maxCalls: 10 },
      new ModelQueue(4, 50),
    );
    await expect(
      Promise.all(
        [1, 2, 3].map(() =>
          wide.complete(request, new AbortController().signal),
        ),
      ),
    ).resolves.toHaveLength(3);
  });

  it('does not call the model when a queued job was aborted while waiting', async () => {
    const queue = new ModelQueue(1, 1000);
    let release: (() => void) | undefined;
    const held = queue.run(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const fakeFetch = jest.spyOn(globalThis, 'fetch');
    const controller = new AbortController();
    const waiting = new QwenDfmExplanationProvider(config, queue).complete(
      request,
      controller.signal,
    );
    controller.abort();
    release?.();
    await held;
    await expect(waiting).rejects.toThrow('MODEL_TIMEOUT');
    expect(fakeFetch).not.toHaveBeenCalled();
  });
});
