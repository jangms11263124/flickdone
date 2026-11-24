import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { sha256Hex } from '../../src/auth/auth-crypto';
import { uuidv7 } from '../../src/common/uuid';
import * as s from '../../src/db/schema';
import type { OrderAuthHarness } from './order-auth.fixture';

/** 하루 동안 유효한 비회원 세션을 만들고 id를 돌려준다 (토큰 원문은 쓰지 않는다) */
export async function createGuestSession(harness: OrderAuthHarness) {
  const [session] = await harness.db
    .insert(s.guestSessions)
    .values({
      id: uuidv7(),
      tokenHash: sha256Hex(randomBytes(32).toString('base64url')),
      expiresAt: new Date(Date.now() + 86_400_000),
    })
    .returning();
  if (!session) throw new Error('비회원 세션 생성 실패');
  return session.id;
}

/**
 * 일회용 DB 풀에서 연결 하나를 빌려 `channel`의 NOTIFY를 받는다.
 * 받은 본문은 `onPayload`로 넘기고(없으면 빈 문자열), 시험이 끝나면 `release()`한다.
 */
export async function listenTo(
  harness: OrderAuthHarness,
  channel: string,
  onPayload: (payload: string) => void,
): Promise<PoolClient> {
  const listener = await harness.db.$client.connect();
  listener.on('notification', (message) => {
    if (message.channel === channel) onPayload(message.payload ?? '');
  });
  try {
    await listener.query(`LISTEN ${channel}`);
  } catch (error) {
    listener.release();
    throw error;
  }
  return listener;
}
