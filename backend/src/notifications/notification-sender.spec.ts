import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';
import type { Db } from '../db/drizzle.module';
import type { Mailer } from '../mail/mailer';
import { NotificationSender, withTimeout } from './notification-sender';

const SMTP = {
  NODE_ENV: 'development',
  SMTP_URL: 'smtp://127.0.0.1:1025',
} as const;

function sender(env: Partial<Env>) {
  const config = {
    get: (key: keyof Env) => env[key],
  } as unknown as ConfigService<Env, true>;
  return new NotificationSender({} as Db, {} as Mailer, config);
}

describe('알림 발송기 켜기·끄기', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('SMTP_URL이 있으면 5초마다 돌고, 종료 때 끈다', async () => {
    const s = sender(SMTP);
    const runOnce = jest.spyOn(s, 'runOnce').mockResolvedValue(false);
    s.onApplicationBootstrap();
    expect(jest.getTimerCount()).toBe(1);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(runOnce).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(runOnce).toHaveBeenCalledTimes(2);
    await s.onModuleDestroy();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('앞 회차가 아직 보내는 중이면 다음 5초에 겹쳐 돌지 않는다', async () => {
    const s = sender(SMTP);
    let finish: (more: boolean) => void = () => undefined;
    const runOnce = jest
      .spyOn(s, 'runOnce')
      .mockImplementationOnce(
        () => new Promise((resolve) => (finish = resolve)),
      )
      .mockResolvedValue(false);
    s.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(runOnce).toHaveBeenCalledTimes(1);
    finish(false);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(runOnce).toHaveBeenCalledTimes(2);
    await s.onModuleDestroy();
  });

  it('보내는 중인 1건이 35초 안에 안 끝나면 종료를 더 막지 않는다', async () => {
    const s = sender(SMTP);
    jest
      .spyOn(s, 'runOnce')
      .mockImplementation(() => new Promise<boolean>(() => undefined));
    s.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(5_000);
    let stopped = false;
    const stopping = s.onModuleDestroy().then(() => (stopped = true));
    await jest.advanceTimersByTimeAsync(34_000);
    expect(stopped).toBe(false);
    await jest.advanceTimersByTimeAsync(1_000);
    await stopping;
    expect(stopped).toBe(true);
  });

  it('SMTP_URL이 없으면 주기 실행을 켜지 않고 경고를 한 번 남긴다', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    sender({ NODE_ENV: 'production' }).onApplicationBootstrap();
    expect(jest.getTimerCount()).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('테스트 환경에서는 켜지 않는다 (테스트가 runOnce를 직접 부름)', () => {
    sender({ ...SMTP, NODE_ENV: 'test' }).onApplicationBootstrap();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('종료는 보내는 중인 1건이 끝날 때까지 기다리고, 그 뒤로는 더 집지 않는다', async () => {
    const s = sender(SMTP);
    let finish: (more: boolean) => void = () => undefined;
    const runOnce = jest
      .spyOn(s, 'runOnce')
      .mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    s.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(5_000);
    let stopped = false;
    const stopping = s.onModuleDestroy().then(() => (stopped = true));
    await jest.advanceTimersByTimeAsync(30_000); // 보내는 중(30초)에는 끝나지 않는다
    expect(stopped).toBe(false);
    finish(true); // 보낼 알림이 더 있어도
    await stopping;
    expect(runOnce).toHaveBeenCalledTimes(1);
  });

  it('주기 실행이 실패하면 오류 코드만 남긴다 (오류 문장의 주소는 남기지 않음)', async () => {
    const s = sender(SMTP);
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    jest.spyOn(s, 'runOnce').mockRejectedValue(
      Object.assign(new Error('연결 실패 <a@b.example>'), {
        code: 'ECONNREFUSED',
      }),
    );
    s.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(5_000);
    await s.onModuleDestroy();
    expect(error).toHaveBeenCalledWith('알림 발송 중단: ECONNREFUSED');
  });

  it('DB 오류는 drizzle이 감싼 원인(cause)의 pg 코드로 남긴다', async () => {
    const s = sender(SMTP);
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    jest.spyOn(s, 'runOnce').mockRejectedValue(
      Object.assign(new Error('Failed query: select ...'), {
        cause: { code: '57P01' },
      }),
    );
    s.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(5_000);
    await s.onModuleDestroy();
    expect(error).toHaveBeenCalledWith('알림 발송 중단: 57P01');
  });
});

describe('발송 시간 제한 (ERD 7.4 30초)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('제한 안에 끝나면 결과를 그대로 돌려준다', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 30_000)).resolves.toBe(
      'ok',
    );
    expect(jest.getTimerCount()).toBe(0);
  });

  it('제한을 넘기면 SEND_TIMEOUT 코드로 실패한다', async () => {
    const never = new Promise<never>(() => undefined);
    const result = withTimeout(never, 30_000);
    const assertion = expect(result).rejects.toMatchObject({
      code: 'SEND_TIMEOUT',
    });
    await jest.advanceTimersByTimeAsync(30_000);
    await assertion;
  });
});
