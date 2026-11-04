import { z } from 'zod';
import { emailSchema } from '../auth/auth.controller';
import { userRole, userStatus } from '../db/schema';

/** 사용자 관리 요청·응답 형식 (docs/api.md 9장). 응답 스키마는 문서용이자 e2e에서 실제 응답 확인용 */
const role = z.enum(userRole.enumValues);
const status = z.enum(userStatus.enumValues);

export const userListQuerySchema = z.object({
  role: role.optional(),
  status: status.optional(),
  page: z.coerce.number().int().min(1).default(1),
  size: z.coerce.number().int().min(1).max(100).default(20),
});
export const inviteBodySchema = z.strictObject({
  email: emailSchema,
  name: z.string().trim().min(1).max(100).optional(),
  role: z.enum(['OPERATOR', 'ADMIN']).default('OPERATOR'),
});
export const updateUserBodySchema = z
  .strictObject({
    role: role.optional().describe('OPERATOR ↔ ADMIN만. 고객 ↔ 직원은 409'),
    status: z
      .enum(['ACTIVE', 'DISABLED'])
      .optional()
      .describe('ACTIVE = 재활성화 (비밀번호 없는 초대 계정은 INVITED로)'),
  })
  .refine(
    (b) => b.role !== undefined || b.status !== undefined,
    'role·status 중 하나는 보내야 합니다',
  );

export const adminUserSchema = z.strictObject({
  publicId: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  role,
  status,
  createdAt: z.iso.datetime(),
});
export const adminUserListResponseSchema = z.strictObject({
  items: z.array(adminUserSchema),
  page: z.int(),
  size: z.int(),
  total: z.int(),
});
