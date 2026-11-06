import { randomBytes } from 'node:crypto';
import { asc, eq, sql } from 'drizzle-orm';
import type { Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import type { Db } from '../db/drizzle.module';
import { serviceClients, serviceScope } from '../db/schema';
import { publicId, sha256Hex } from './auth-crypto';
import { SERVICE_TOKEN_PREFIX } from './auth.guard';

/**
 * 외부 시스템 토큰(ERD 7장 service_clients)의 발급·폐기·목록. 관리자 API(api.md 8장)와 운영자 CLI(tools/service-token.ts)가 같이 쓴다.
 * 평문 토큰은 발급 결과로 한 번만 돌려주고 DB에는 SHA-256만 저장한다
 */
export type ServiceScope = (typeof serviceScope.enumValues)[number];

/** 이름: 앞뒤 공백을 뺀 1~100자, 제어 문자(줄바꿈·탭·NUL 등) 없음 */
export function validServiceClientName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length >= 1 && trimmed.length <= 100 && !/\p{Cc}/u.test(name);
}

export async function issueServiceToken(
  db: Db | Tx,
  name: string,
  scopes: ServiceScope[],
) {
  if (
    !validServiceClientName(name) ||
    !scopes.length ||
    scopes.some((scope) => !serviceScope.enumValues.includes(scope))
  )
    throw new Error('INVALID_ARGUMENTS');
  const token = SERVICE_TOKEN_PREFIX + randomBytes(32).toString('base64url');
  const [client] = await db
    .insert(serviceClients)
    .values({
      id: uuidv7(),
      publicId: publicId('svc'),
      name: name.trim(),
      scopes: [...new Set(scopes)],
      tokenHash: sha256Hex(token),
    })
    .returning(clientColumns);
  if (!client) throw new Error('서비스 토큰 발급 실패');
  return { ...client, token };
}

/** 폐기. 이미 폐기했으면 처음 폐기 시각을 그대로 둔다. 없으면 undefined */
export async function revokeServiceToken(db: Db | Tx, identifier: string) {
  const [client] = await db
    .update(serviceClients)
    .set({ revokedAt: sql`coalesce(${serviceClients.revokedAt}, now())` })
    .where(eq(serviceClients.publicId, identifier))
    .returning(clientColumns);
  return client;
}

/** 폐기한 것까지 만든 순서로 (id = uuidv7). 토큰 해시는 읽지 않는다 */
export function listServiceClients(db: Db | Tx) {
  return db
    .select(clientColumns)
    .from(serviceClients)
    .orderBy(asc(serviceClients.id));
}

const clientColumns = {
  publicId: serviceClients.publicId,
  name: serviceClients.name,
  scopes: serviceClients.scopes,
  revokedAt: serviceClients.revokedAt,
};
