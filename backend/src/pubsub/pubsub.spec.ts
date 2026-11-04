import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';
import { KakaoModelJobPubSub, KakaoPubSub, PubSubError } from './pubsub';

type Received = { req: IncomingMessage; body: string };

function pubsubAt(endpoint?: string, topic = 'analysis requests'): KakaoPubSub {
  const env: Partial<Env> = endpoint
    ? {
        PUBSUB_TOPIC_ID: topic,
        PUBSUB_ENDPOINT: endpoint,
        PUBSUB_ACCESS_KEY: 'test-access',
        PUBSUB_SECRET_KEY: 'test-secret',
      }
    : {};
  // ConfigService는 없는 키를 process.env에서 찾으므로, 셸의 PUBSUB_*가 섞이지 않게 가짜를 쓴다
  const config = { get: (key: keyof Env) => env[key] };
  return new KakaoPubSub(config as unknown as ConfigService<Env, true>);
}

/** 정해진 상태·본문으로 답하는 가짜 Pub/Sub. status가 0이면 답하지 않는다 */
async function fakePubSub(
  status: number,
  body: string,
  headers: Record<string, string> = {},
): Promise<{ url: string; received: Received[]; server: Server }> {
  const received: Received[] = [];
  const server = createServer((req, res) => {
    let data = '';
    req.on('data', (chunk: Buffer) => (data += chunk.toString()));
    req.on('end', () => {
      received.push({ req, body: data });
      if (status) res.writeHead(status, headers).end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, received, server };
}

async function codeOf(work: Promise<unknown>): Promise<string> {
  const error: unknown = await work.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PubSubError);
  return (error as PubSubError).code;
}

describe('KakaoPubSub', () => {
  let server: Server | undefined;
  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve) ?? resolve(null));
    server = undefined;
  });

  it('CPU 작업은 형상 분석과 다른 토픽으로 보낸다', async () => {
    const fake = await fakePubSub(200, '{"messageIds":["m1"]}');
    server = fake.server;
    const values: Partial<Env> = {
      PUBSUB_ENDPOINT: fake.url,
      PUBSUB_TOPIC_ID: 'analysis',
      PUBSUB_MODEL_JOB_TOPIC_ID: 'model-cpu',
      PUBSUB_ACCESS_KEY: 'test-access',
      PUBSUB_SECRET_KEY: 'test-secret',
    };
    const config = {
      get: (key: keyof Env) => values[key],
    } as unknown as ConfigService<Env, true>;
    await new KakaoModelJobPubSub(config).publish([
      { jobPublicId: 'mjb_test' },
    ]);
    expect(fake.received[0]?.req.url).toBe('/v2/topics/model-cpu/publish');
    delete values.PUBSUB_MODEL_JOB_TOPIC_ID;
    expect(new KakaoModelJobPubSub(config).configured).toBe(false);
    expect(new KakaoPubSub(config).configured).toBe(true);
  });

  it('설정이 없으면 configured=false, 발행은 PUBSUB_NOT_CONFIGURED', async () => {
    const pubsub = pubsubAt();
    expect(pubsub.configured).toBe(false);
    expect(await codeOf(pubsub.publish([{ a: 1 }]))).toBe(
      'PUBSUB_NOT_CONFIGURED',
    );
  });

  it('v2 발행: 토픽 경로·인증 헤더, 메시지마다 Base64 JSON data', async () => {
    const fake = await fakePubSub(200, '{"messageIds":["m1","m2"]}');
    server = fake.server;
    const messages = [{ jobId: 'j1', unit: 'MM' }, { jobId: '작업2' }];
    // 끝 슬래시는 한 번만 붙는다
    await pubsubAt(`${fake.url}/`).publish(messages);

    expect(fake.received).toHaveLength(1);
    const [{ req, body }] = fake.received as [Received];
    expect(req.method).toBe('POST');
    expect(req.url).toBe('/v2/topics/analysis%20requests/publish');
    expect(req.headers['credential-id']).toBe('test-access');
    expect(req.headers['credential-secret']).toBe('test-secret');
    expect(req.headers['content-type']).toBe('application/json');
    const sent = JSON.parse(body) as { messages: { data: string }[] };
    expect(
      sent.messages.map((m): unknown =>
        JSON.parse(Buffer.from(m.data, 'base64').toString('utf8')),
      ),
    ).toEqual(messages);
  });

  it('오류 응답은 상태 코드만 담은 PUBSUB_HTTP_*', async () => {
    const fake = await fakePubSub(
      503,
      '{"error":{"code":14,"message":"secret detail"}}',
    );
    server = fake.server;
    const code = await codeOf(pubsubAt(fake.url).publish([{}]));
    expect(code).toBe('PUBSUB_HTTP_503');
  });

  it('리다이렉트는 따라가지 않는다 (다른 주소로 키를 보내지 않음)', async () => {
    const fake = await fakePubSub(307, '', { Location: 'http://127.0.0.1:1/' });
    server = fake.server;
    expect(await codeOf(pubsubAt(fake.url).publish([{}]))).toBe(
      'PUBSUB_HTTP_307',
    );
    expect(fake.received).toHaveLength(1);
  });

  it.each([
    ['JSON이 아님', 'not json'],
    ['messageIds 없음', '{}'],
    ['messageIds 수가 다름', '{"messageIds":["m1"]}'],
  ])('응답 형식이 틀리면 PUBSUB_INVALID_RESPONSE (%s)', async (_, body) => {
    const fake = await fakePubSub(200, body);
    server = fake.server;
    expect(await codeOf(pubsubAt(fake.url).publish([{}, {}]))).toBe(
      'PUBSUB_INVALID_RESPONSE',
    );
  });

  it('응답이 없으면 시간 제한 뒤 PUBSUB_TIMEOUT', async () => {
    const fake = await fakePubSub(0, '');
    server = fake.server;
    const pubsub = pubsubAt(fake.url);
    pubsub.timeoutMs = 100;
    expect(await codeOf(pubsub.publish([{}]))).toBe('PUBSUB_TIMEOUT');
  });

  it('연결할 수 없으면 PUBSUB_UNAVAILABLE', async () => {
    const fake = await fakePubSub(200, '');
    const { url } = fake;
    await new Promise((resolve) => fake.server.close(resolve));
    expect(await codeOf(pubsubAt(url).publish([{}]))).toBe(
      'PUBSUB_UNAVAILABLE',
    );
  });
});
