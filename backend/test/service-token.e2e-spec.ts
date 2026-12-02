import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import {
  issueServiceToken,
  revokeServiceToken,
} from '../src/auth/service-clients';
import {
  checkedDatabase,
  listServiceTokens,
  parseArguments,
} from '../tools/service-token';
import { serviceClients } from '../src/db/schema';
import {
  createOrderAuthHarness,
  type OrderAuthHarness,
} from './support/order-auth.fixture';

describe('173 서비스 토큰 도구의 안전 조건', () => {
  it('발급·폐기는 yes와 DB 이름 확인을 요구하고 원격은 별도 명시해야 한다', () => {
    const args = parseArguments([
      'issue',
      '--name',
      'GPU 시험',
      '--scope',
      'GPU_WORKER',
    ]);
    const address = 'postgres://localhost/temporary';
    expect(() => checkedDatabase(address, args)).toThrow(
      'DATABASE_CONFIRMATION_REQUIRED',
    );
    expect(() =>
      checkedDatabase(address, {
        ...args,
        yes: true,
        confirmDatabase: 'wrong',
      }),
    ).toThrow('DATABASE_CONFIRMATION_REQUIRED');
    expect(
      checkedDatabase(address, {
        ...args,
        yes: true,
        confirmDatabase: 'temporary',
      }),
    ).toBe(address);
    expect(() =>
      checkedDatabase('postgres://unreachable.invalid/temporary', {
        ...args,
        yes: true,
        confirmDatabase: 'temporary',
      }),
    ).toThrow('DATABASE_CONFIRMATION_REQUIRED');
    expect(() =>
      parseArguments(['issue', '--name', 'GPU', '--scope', 'UNRECOGNIZED']),
    ).toThrow('INVALID_SCOPE');
    expect(() => parseArguments(['issue', '--scope', 'GPU_WORKER'])).toThrow(
      'INVALID_ARGUMENTS',
    );
    expect(() => parseArguments(['revoke', '--yes'])).toThrow(
      'INVALID_ARGUMENTS',
    );
  });
});

const describeDb = process.env.DATABASE_URL ? describe : describe.skip;
describeDb('173 서비스 토큰 발급·폐기와 실제 인증', () => {
  let context: OrderAuthHarness;
  beforeAll(async () => {
    context = await createOrderAuthHarness();
  }, 30_000);
  afterAll(async () => context?.close());

  it('발급 토큰은 GPU API에만 통과하고 DB에는 해시만 저장되며 폐기하면 401이다', async () => {
    const issued = await issueServiceToken(context.db, 'GPU 시험', [
      'GPU_WORKER',
    ]);
    expect(
      Buffer.from(issued.token.slice(4), 'base64url').length,
    ).toBeGreaterThanOrEqual(32);
    const [row] = await context.db
      .select()
      .from(serviceClients)
      .where(eq(serviceClients.publicId, issued.publicId));
    expect(
      row!.tokenHash ===
        createHash('sha256').update(issued.token).digest('hex'),
    ).toBe(true);
    expect(JSON.stringify(row).includes(issued.token)).toBe(false);
    await request(context.app.getHttpServer())
      .post('/api/v1/internal/gpu/jobs/claim')
      .set('Authorization', 'Bearer ' + issued.token)
      .send({ workerId: 'test' })
      .expect(204);
    const other = await issueServiceToken(context.db, '다른 범위', [
      'PRODUCTION_READ',
    ]);
    await request(context.app.getHttpServer())
      .post('/api/v1/internal/gpu/jobs/claim')
      .set('Authorization', 'Bearer ' + other.token)
      .send({ workerId: 'test' })
      .expect(403);
    const listed = await listServiceTokens(context.db);
    expect(
      listed.every(
        (value) =>
          Object.keys(value)
            .sort((a, b) => a.localeCompare(b))
            .join(',') === 'name,publicId,revoked,scopes',
      ),
    ).toBe(true);
    expect(
      (await revokeServiceToken(context.db, issued.publicId))?.revokedAt,
    ).toBeInstanceOf(Date);
    await request(context.app.getHttpServer())
      .post('/api/v1/internal/gpu/jobs/claim')
      .set('Authorization', 'Bearer ' + issued.token)
      .send({ workerId: 'test' })
      .expect(401);
    expect(
      (await listServiceTokens(context.db)).find(
        (value) => value.publicId === issued.publicId,
      )?.revoked,
    ).toBe(true);
  });

  it('실제 CLI는 발급 평문을 한 번만 반환하고 list에는 토큰·해시가 없다', async () => {
    function run(
      args: string[],
    ): Promise<{ code: number | null; stdout: string }> {
      return new Promise((accept, reject) => {
        const child = spawn(
          process.execPath,
          ['-r', 'ts-node/register', 'tools/service-token.ts', ...args],
          {
            cwd: resolve(__dirname, '..'),
            env: process.env,
            shell: false,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'ignore'],
          },
        );
        let stdout = '';
        child.stdout.on('data', (data: Buffer) => {
          stdout += data.toString();
        });
        child.on('error', () => reject(new Error('TOKEN_TOOL_TEST_FAILED')));
        child.on('close', (code) => accept({ code, stdout }));
      });
    }
    const database = new URL(process.env.DATABASE_URL!).pathname.slice(1); // NOSONAR 단언을 빼면 tsc 오류(strictNullChecks)
    const result = await run([
      'issue',
      '--name',
      'CLI 시험',
      '--scope',
      'GPU_WORKER',
      '--yes',
      '--confirm-database',
      database,
    ]);
    expect(result.code).toBe(0);
    const lines = result.stdout.trim().split(/\r?\n/);
    expect(lines.length).toBe(1);
    expect(/^svc_[A-Za-z0-9_-]+$/.test(lines[0]!)).toBe(true);
    const token = lines[0]!;
    await request(context.app.getHttpServer())
      .post('/api/v1/internal/gpu/jobs/claim')
      .set('Authorization', 'Bearer ' + token)
      .send({ workerId: 'test' })
      .expect(204);
    const list = await run(['list']);
    expect(list.code).toBe(0);
    expect(list.stdout.includes(token)).toBe(false);
    expect(list.stdout.includes('tokenHash')).toBe(false);
    const rows = JSON.parse(list.stdout) as {
      publicId: string;
      name: string;
    }[];
    const identifier = rows.find((row) => row.name === 'CLI 시험')!.publicId;
    const revoked = await run([
      'revoke',
      identifier,
      '--yes',
      '--confirm-database',
      database,
    ]);
    expect(revoked.code).toBe(0);
    await request(context.app.getHttpServer())
      .post('/api/v1/internal/gpu/jobs/claim')
      .set('Authorization', 'Bearer ' + token)
      .send({ workerId: 'test' })
      .expect(401);
  }, 60_000);
});
