import { z } from 'zod';
import { orderStatus } from '../db/schema';

// 공통 status-events 요청. 각 상태 전이의 업무 조건은 담당 서비스에서 검사한다.
export const orderStatusSchema = z
  .object({
    toStatus: z.enum(orderStatus.enumValues),
    reason: z.string().trim().optional(),
    // 사람 사용자의 이벤트 시각·출처는 서버가 정하므로 입력값을 사용하지 않는다.
    occurredAt: z.unknown().optional(),
    source: z.unknown().optional(),
  })
  .refine((command) => command.toStatus !== 'REJECTED' || command.reason, {
    path: ['reason'],
    message: '반려 사유가 필요합니다',
  });

export type OrderStatusCommand = z.infer<typeof orderStatusSchema>;
