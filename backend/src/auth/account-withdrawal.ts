import { randomBytes } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { ApiError } from '../common/api-error';
import { retryOnceOnDeadlock } from '../common/deadlock';
import { IdempotencyService, type Tx } from '../common/idempotency.service';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import {
  notificationDocuments,
  notifications,
  orders,
  quotes,
  userAddresses,
  users,
} from '../db/schema';
import { FINAL_ORDER_STATUSES } from '../orders/order-final-status';
import { clearCustomerTexts } from '../quotes/customer-text';
import { revokeSessions, revokeUserTokens } from './account-tokens';
import { WITHDRAWN_EMAIL_DOMAIN } from './auth.constants';
import { assertActiveActor, type AuthUser } from './auth.guard';
import { AuthService, assertPassword } from './auth.service';

const accountColumns = {
  publicId: users.publicId,
  email: users.email,
  passwordHash: users.passwordHash,
  role: users.role,
  status: users.status,
  tokenVersion: users.tokenVersion,
  deletedAt: users.deletedAt,
};

/** 탈퇴를 막는 항목 (docs/api.md DELETE /me). 여러 개면 이 순서로 첫 번째를 알린다 */
type ActiveItem = 'ORDER_IN_PROGRESS' | 'REFUND_PENDING' | 'QUOTE_IN_REVIEW';

/** 새 주문·검토 견적은 회원 쓰기라 잠근 회원 행 뒤에서 기다리고, 끝난 주문은 다시 열리지 않는다 → 주문은 잠그지 않는다 */
async function activeItem(tx: Tx, userId: string): Promise<ActiveItem | null> {
  const ended = sql.join(
    FINAL_ORDER_STATUSES.map((s) => sql`${s}`),
    sql`, `,
  );
  const result = await tx.execute<{ reason: ActiveItem | null }>(sql`
    SELECT CASE
      WHEN EXISTS (SELECT 1 FROM orders
                    WHERE customer_id = ${userId} AND status NOT IN (${ended}))
        THEN 'ORDER_IN_PROGRESS'
      WHEN EXISTS (SELECT 1 FROM orders
                    WHERE customer_id = ${userId} AND payment_status = 'REFUND_REQUESTED')
        THEN 'REFUND_PENDING'
      WHEN EXISTS (SELECT 1 FROM quotes
                    WHERE customer_id = ${userId} AND status = 'IN_REVIEW')
        THEN 'QUOTE_IN_REVIEW'
    END AS reason`);
  return result.rows[0]?.reason ?? null;
}

/**
 * 이메일은 고유해야 하므로 형식이 맞는 익명 주소로 바꾼다 → 같은 이메일로 다시 가입할 수 있다 (ERD 5.11).
 * 이 도메인은 가입·초대에 못 쓰지만, 막기 전에 같은 주소로 가입한 계정이 있으면 무작위 꼬리를 붙여 피한다.
 * 막은 뒤에는 이 도메인 주소가 탈퇴로만 생기므로 확인과 변경 사이에 새로 겹치지 않는다
 */
async function anonymousEmail(tx: Tx, userPublicId: string): Promise<string> {
  const email = `deleted+${userPublicId}@${WITHDRAWN_EMAIL_DOMAIN}`;
  const [taken] = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email));
  if (!taken) return email;
  const suffix = randomBytes(6).toString('hex');
  return `deleted+${userPublicId}.${suffix}@${WITHDRAWN_EMAIL_DOMAIN}`;
}

/**
 * 회원 탈퇴 (docs/api.md DELETE /me, docs/erd.md 5.11). 회원 행을 배타 잠금한 뒤 비밀번호를 확인하고 한 트랜잭션에서 정리한다.
 * 주문 기록(주문된 견적의 글·사양서, 주문 품목 파일)은 남긴다. 원본 객체는 FilePurge가 지운다
 */
@Injectable()
export class AccountWithdrawal {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly auth: AuthService,
    private readonly idempotency: IdempotencyService,
  ) {}

  async withdraw(actor: AuthUser, password: string, ip: string): Promise<void> {
    // 실패 집계는 트랜잭션 밖 → 계정 행을 잠근 채 연결을 하나 더 잡지 않는다. 이메일은 탈퇴로만 바뀌고 그때는 잠근 뒤 401
    const [current] = await this.db
      .select(accountColumns)
      .from(users)
      .where(eq(users.id, actor.id));
    assertActiveActor(current, actor, '다시 로그인하세요');
    const tickets = await this.auth.beginPasswordCheck(current.email, ip);
    let confirmed = false;
    try {
      // 잠금 순서(ERD 1.5·5.8)를 지켜도 교착이 나면 한 번 다시 한다
      await retryOnceOnDeadlock(() =>
        this.db.transaction((tx) =>
          this.withdrawLocked(tx, actor, password, () => (confirmed = true)),
        ),
      );
    } finally {
      // 비밀번호가 맞았으면 409·오류로 끝나도 이번 시도는 되돌린다 (로그인 성공과 같음)
      if (confirmed) await this.auth.passwordConfirmed(tickets);
    }
  }

  private async withdrawLocked(
    tx: Tx,
    actor: AuthUser,
    password: string,
    onConfirmed: () => void,
  ): Promise<void> {
    // 사용자 행 자체를 고치는 요청 → 처음부터 배타 잠금 (ERD 5.10)
    const [account] = await tx
      .select(accountColumns)
      .from(users)
      .where(eq(users.id, actor.id))
      .for('update');
    assertActiveActor(account, actor, '다시 로그인하세요');
    // 잠근 행의 해시로 확인. 틀리면 막는 항목보다 먼저 401 → 비밀번호 없이 주문·검토 여부가 드러나지 않는다
    await assertPassword(account.passwordHash, password);
    onConfirmed();
    const reason = await activeItem(tx, actor.id);
    if (reason)
      throw new ApiError(
        HttpStatus.CONFLICT,
        'ACCOUNT_HAS_ACTIVE_ITEMS',
        '진행 중인 주문·환불이나 검토 중인 견적이 있어 탈퇴할 수 없습니다',
        { reason },
      );

    const anonymous = await anonymousEmail(tx, account.publicId);
    await tx
      .update(users)
      .set({
        email: anonymous,
        name: null,
        phone: null,
        passwordHash: null,
        deletedAt: sql`now()`,
        tokenVersion: sql`${users.tokenVersion} + 1`,
      })
      .where(eq(users.id, actor.id));
    await revokeSessions(tx, actor.id);
    await revokeUserTokens(tx, actor.id);
    // 발송기의 보내기 직전 확인(ERD 7.4)보다 먼저 취소된 알림만 안 보낸다. 그 확인을 지나 보내는 중인 메일은 탈퇴 뒤 도착할 수 있다(회수 불가)
    await tx
      .update(notifications)
      .set({ status: 'CANCELLED', leaseUntil: null, nextAttemptAt: null })
      .where(
        and(
          eq(notifications.userId, actor.id),
          inArray(notifications.status, ['PENDING', 'SENDING']),
        ),
      );
    await tx
      .update(notifications)
      .set({ recipientEmail: anonymous })
      .where(eq(notifications.userId, actor.id));
    // 메일에 붙인 PDF 저장본에는 받는 분 이름이 있다. 알림 행을 위에서 잠갔으므로 발송기의 저장이 끝난 뒤 지운다 (S15P31D110-362)
    await tx
      .delete(notificationDocuments)
      .where(
        inArray(
          notificationDocuments.notificationId,
          tx
            .select({ id: notifications.id })
            .from(notifications)
            .where(eq(notifications.userId, actor.id)),
        ),
      );
    // 회원 이름·연락처처럼 주문의 받는 분·배송지도 지운다. 동의 시각은 동의 기록으로 남긴다 (S15P31D110-287).
    // 탈퇴는 끝난 주문만 있을 때 되므로 이 행을 바꾸는 다른 쓰기와 겹치지 않는다
    await tx
      .update(orders)
      .set({
        recipientName: null,
        recipientPhone: null,
        shippingPostalCode: null,
        shippingAddress1: null,
        shippingAddress2: null,
        shippingNote: null,
      })
      .where(eq(orders.customerId, actor.id));
    // 저장해 둔 배송지도 개인정보라 행째 지운다 (ERD 5.11 · 5.14). 배송지 쓰기도 회원 행을 잠그므로 겹치지 않는다
    await tx.delete(userAddresses).where(eq(userAddresses.userId, actor.id));
    await this.purgeFiles(tx, actor.id);
    // 여러 견적은 id 순으로 잠근다 (ERD 1.5)
    const open = await tx
      .select({ id: quotes.id })
      .from(quotes)
      .where(
        and(
          eq(quotes.customerId, actor.id),
          sql`NOT EXISTS (SELECT 1 FROM orders o WHERE o.quote_id = ${quotes.id})`,
        ),
      )
      .orderBy(asc(quotes.id))
      .for('update');
    await clearCustomerTexts(
      tx,
      open.map((q) => q.id),
    );
    await this.idempotency.deleteScopes(tx, 'USER', [actor.id]);
  }

  /** 주문 품목도, 주문된 견적의 현재 사양서도 아닌 회원 파일: 원본 삭제 + 이름 비움. 이미 지운 파일도 이름은 비운다 */
  private async purgeFiles(tx: Tx, userId: string): Promise<void> {
    await tx.execute(sql`
      UPDATE uploaded_files f
         SET deleted_at = coalesce(f.deleted_at, now()), original_name = NULL
       WHERE f.owner_id = ${userId}
         AND (f.deleted_at IS NULL OR f.original_name IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM order_items oi WHERE oi.file_id = f.id)
         AND NOT EXISTS (SELECT 1 FROM orders o JOIN quotes q ON q.id = o.quote_id
                          WHERE q.spec_file_id = f.id)`);
  }
}
