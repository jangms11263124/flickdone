/** 운영자 전용 서비스 토큰 도구. 평문은 발급 때 stdout에 한 번만, DB에는 SHA-256만 저장한다. */
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { publicId, sha256Hex } from '../src/auth/auth-crypto';
import type { Db } from '../src/db/drizzle.module';
import * as schema from '../src/db/schema';
import { uuidv7 } from '../src/common/uuid';

type Scope = (typeof schema.serviceScope.enumValues)[number];
type Options = {
  command: 'issue' | 'revoke' | 'list';
  name?: string;
  scopes: Scope[];
  publicId?: string;
  yes: boolean;
  allowRemote: boolean;
  confirmDatabase?: string;
};

export function parseArguments(args: string[]): Options {
  const [command, ...rest] = args.filter((value) => value !== '--');
  if (!['issue', 'revoke', 'list'].includes(command ?? ''))
    throw new Error('INVALID_ARGUMENTS');
  const options: Options = {
    command: command as Options['command'],
    scopes: [],
    yes: false,
    allowRemote: false,
  };
  for (let i = 0; i < rest.length; i++) {
    const key = rest[i];
    if (key === '--yes') {
      if (options.yes) throw new Error('INVALID_ARGUMENTS');
      options.yes = true;
    } else if (key === '--allow-remote') {
      if (options.allowRemote) throw new Error('INVALID_ARGUMENTS');
      options.allowRemote = true;
    } else if (
      key === '--name' ||
      key === '--scope' ||
      key === '--confirm-database'
    ) {
      const value = rest[++i];
      if (!value || value.startsWith('--') || /[\r\n\0]/.test(value))
        throw new Error('INVALID_ARGUMENTS');
      if (key === '--name') {
        if (options.name) throw new Error('INVALID_ARGUMENTS');
        options.name = value.trim();
      } else if (key === '--confirm-database') {
        if (options.confirmDatabase) throw new Error('INVALID_ARGUMENTS');
        options.confirmDatabase = value;
      } else {
        if (
          !schema.serviceScope.enumValues.includes(value as Scope) ||
          options.scopes.includes(value as Scope)
        )
          throw new Error('INVALID_SCOPE');
        options.scopes.push(value as Scope);
      }
    } else if (
      command === 'revoke' &&
      !options.publicId &&
      key &&
      !key.startsWith('--')
    )
      options.publicId = key;
    else throw new Error('INVALID_ARGUMENTS');
  }
  if (
    (command === 'issue' &&
      (!options.name ||
        options.name.length > 100 ||
        options.scopes.length === 0 ||
        options.publicId)) ||
    (command === 'revoke' &&
      (!options.publicId ||
        !/^svc_[A-Za-z0-9_-]{1,20}$/.test(options.publicId))) ||
    (command !== 'issue' && (options.name || options.scopes.length))
  )
    throw new Error('INVALID_ARGUMENTS');
  return options;
}

export function checkedDatabase(
  value: string | undefined,
  options: Options,
): string {
  try {
    if (!value) throw new Error();
    const url = new URL(value);
    const database = decodeURIComponent(url.pathname.slice(1));
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    // libpq의 별도 host/서비스 우회 설정을 허용하지 않는다. 접속 주소는 출력하지 않는다.
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !database ||
      [...url.searchParams.keys()].some((key) =>
        /host|service|dbname/i.test(key),
      ) ||
      process.env.PGHOSTADDR ||
      process.env.PGSERVICE ||
      ((!local || process.env.NODE_ENV === 'production') &&
        !options.allowRemote) ||
      (options.command !== 'list' &&
        (!options.yes || options.confirmDatabase !== database))
    )
      throw new Error();
    return value;
  } catch {
    throw new Error('DATABASE_CONFIRMATION_REQUIRED');
  }
}

export async function issueServiceToken(db: Db, name: string, scopes: Scope[]) {
  if (
    !name.trim() ||
    name.trim().length > 100 ||
    /[\r\n\0]/.test(name) ||
    !scopes.length ||
    scopes.some((scope) => !schema.serviceScope.enumValues.includes(scope))
  )
    throw new Error('INVALID_ARGUMENTS');
  const token = 'svc_' + randomBytes(32).toString('base64url');
  const identifier = publicId('svc');
  await db.insert(schema.serviceClients).values({
    id: uuidv7(),
    publicId: identifier,
    name: name.trim(),
    scopes: [...new Set(scopes)],
    tokenHash: sha256Hex(token),
  });
  return { publicId: identifier, token };
}

export async function revokeServiceToken(db: Db, identifier: string) {
  const rows = await db
    .update(schema.serviceClients)
    .set({ revokedAt: new Date() })
    .where(eq(schema.serviceClients.publicId, identifier))
    .returning({ publicId: schema.serviceClients.publicId });
  return rows.length > 0;
}

export async function listServiceTokens(db: Db) {
  const rows = await db
    .select({
      publicId: schema.serviceClients.publicId,
      name: schema.serviceClients.name,
      scopes: schema.serviceClients.scopes,
      revokedAt: schema.serviceClients.revokedAt,
    })
    .from(schema.serviceClients);
  return rows.map(({ revokedAt, ...row }) => ({
    ...row,
    revoked: revokedAt !== null,
  }));
}

export async function main(args = process.argv.slice(2)): Promise<number> {
  let pool: Pool | undefined;
  try {
    const options = parseArguments(args);
    const url = checkedDatabase(process.env.DATABASE_URL, options);
    pool = new Pool({
      connectionString: url,
      connectionTimeoutMillis: 5000,
      statement_timeout: 5000,
    });
    pool.on('error', () => {
      console.error('SERVICE_TOKEN_DATABASE_UNAVAILABLE');
    });
    const db = drizzle(pool, { schema, casing: 'snake_case' });
    if (options.command === 'issue') {
      const issued = await issueServiceToken(db, options.name!, options.scopes);
      console.error(`발급 ID: ${issued.publicId}`);
      console.log(issued.token); // 의도한 유일한 평문 출력. 실행 로그/보고서로 수집하지 않는다.
    } else if (options.command === 'revoke') {
      if (!(await revokeServiceToken(db, options.publicId!))) {
        console.error('SERVICE_CLIENT_NOT_FOUND');
        return 1;
      }
      console.log('SERVICE_CLIENT_REVOKED');
    } else console.log(JSON.stringify(await listServiceTokens(db)));
    return 0;
  } catch {
    console.error(
      'SERVICE_TOKEN_COMMAND_FAILED: 인자·범위·DB 확인 옵션과 접속 권한을 확인하세요.',
    );
    return 2;
  } finally {
    await pool?.end().catch(() => {
      console.error('SERVICE_TOKEN_DATABASE_CLOSE_FAILED');
    });
  }
}

if (require.main === module)
  void main().then((code) => {
    process.exitCode = code;
  });
