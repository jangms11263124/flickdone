import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, count, desc, eq } from 'drizzle-orm';
import type { Request } from 'express';
import { ApiError } from '../common/api-error';
import { parseBody } from '../common/validation';
import { DRIZZLE } from '../db/drizzle.module';
import type { Db } from '../db/drizzle.module';
import { orders, payments } from '../db/schema';
import { OrderAuthentication } from './order-authentication';
import {
  orderPaymentHistoryQuerySchema,
  orderPaymentHistoryResponseSchema,
} from './order-payment-history.schema';
import type { OrderPaymentHistory } from './order-payment-history.schema';

@Injectable()
export class OrderPaymentHistoryService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly authentication: OrderAuthentication,
  ) {}

  async list(
    request: Request,
    orderNo: string,
    query: unknown,
  ): Promise<OrderPaymentHistory> {
    // 실제 JWT 검증과 현재 DB 계정 확인은 공통 인증에서 수행한다.
    const actor = await this.authentication.authenticate(request);
    const isCustomer = actor.role === 'CUSTOMER';
    if (!isCustomer && actor.role !== 'OPERATOR' && actor.role !== 'ADMIN') {
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        '조회 권한이 없습니다',
      );
    }
    return this.db.transaction(
      async (tx) => {
        const [order] = await tx
          .select({ id: orders.id })
          .from(orders)
          .where(
            and(
              eq(orders.orderNo, orderNo),
              isCustomer ? eq(orders.customerId, actor.userId) : undefined,
            ),
          );
        // 소유·권한 범위를 먼저 검사하여 잘못된 쿼리로 타 주문의 존재를 드러내지 않는다.
        if (!order) {
          throw new ApiError(
            HttpStatus.NOT_FOUND,
            'NOT_FOUND',
            '주문을 찾을 수 없습니다',
          );
        }
        const { page, size } = parseBody(orderPaymentHistoryQuerySchema, query);
        const match = eq(payments.orderId, order.id);
        // 응답에 필요한 컬럼만 조회한다. 내부 ID·작업자·PG 거래 식별자는 선택하지 않는다.
        const rows = await tx
          .select({
            kind: payments.kind,
            purpose: payments.purpose,
            status: payments.status,
            method: payments.method,
            amountKrw: payments.amountKrw,
            currency: payments.currency,
            occurredAt: payments.occurredAt,
            createdAt: payments.createdAt,
            ...(isCustomer ? {} : { memo: payments.memo }),
          })
          .from(payments)
          .where(match)
          .orderBy(
            desc(payments.occurredAt),
            desc(payments.createdAt),
            desc(payments.id),
          )
          .limit(size)
          .offset((page - 1) * size);
        const [aggregate] = await tx
          .select({ total: count() })
          .from(payments)
          .where(match);
        // 금액의 정밀도를 잃은 DB 값은 잘못된 금융 정보로 응답하지 않고 서버 오류로 처리한다.
        return orderPaymentHistoryResponseSchema.parse({
          items: rows.map((row) => ({
            ...row,
            occurredAt: row.occurredAt.toISOString(),
            createdAt: row.createdAt.toISOString(),
          })),
          page,
          size,
          total: aggregate?.total ?? 0,
        });
      },
      // 페이지와 전체 건수는 같은 스냅샷에서 읽고 결제 확인 쓰기를 잠그지 않는다.
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }
}
