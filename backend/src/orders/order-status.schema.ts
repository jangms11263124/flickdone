import { z } from 'zod';
import { orderStatus, remakeFault } from '../db/schema';

// 공통 status-events 요청. 각 상태 전이의 업무 조건은 담당 서비스에서 검사한다.
export const orderStatusSchema = z
  .object({
    toStatus: z.enum(orderStatus.enumValues),
    reason: z.string().trim().optional(),
    // 재제작 되돌림 전용. 되돌림이 아닌 요청에서는 값을 쓰지 않지만 형식 검사(명세 처리 순서 4번)는 항상 한다.
    itemNos: z
      .array(z.string())
      .min(1)
      .refine((nos) => new Set(nos).size === nos.length, {
        message: '품목 번호가 중복됩니다',
      })
      .optional(),
    fault: z.enum(remakeFault.enumValues).optional(),
    remakeChargeKrw: z.int().nonnegative().optional(),
    // 사람 사용자의 이벤트 시각·출처는 서버가 정하므로 입력값을 사용하지 않는다.
    occurredAt: z.unknown().optional(),
    source: z.unknown().optional(),
  })
  .refine((command) => command.toStatus !== 'REJECTED' || command.reason, {
    path: ['reason'],
    message: '반려 사유가 필요합니다',
  })
  .refine(
    (command) =>
      command.fault !== 'COMPANY' || command.remakeChargeKrw === undefined,
    {
      path: ['remakeChargeKrw'],
      message: '회사 귀책 되돌림에는 청구액을 보낼 수 없습니다',
    },
  );

export type OrderStatusCommand = z.infer<typeof orderStatusSchema>;

/**
 * MES(서비스 토큰) 요청 (api.md 7장). `occurredAt`은 실제 일어난 시각으로 필수 → 늦은 보고(LATE) 판정에 쓴다.
 * `source`는 받아도 무시하고 서버가 MES로 정한다. 되돌림용 필드는 받지 않는다(되돌림은 409)
 */
export const mesStatusSchema = z.object({
  toStatus: z.enum(orderStatus.enumValues),
  reason: z.string().trim().optional(),
  occurredAt: z.iso.datetime({ offset: true }),
  source: z.unknown().optional(),
});
export type MesStatusCommand = z.infer<typeof mesStatusSchema>;
