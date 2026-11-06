import { z } from 'zod';
import { validServiceClientName } from '../auth/service-clients';
import { serviceScope } from '../db/schema';

/** 외부 시스템 토큰 (docs/api.md 8장). clientId = 공개 ID(svc_…). 토큰 원문은 발급 응답에만 */
const scope = z.enum(serviceScope.enumValues);

export const issueServiceClientSchema = z.strictObject({
  name: z
    .string()
    .refine(validServiceClientName, {
      message: '앞뒤 공백을 뺀 1~100자, 제어 문자 없이',
    })
    .describe('구분용 이름 (예: MES). 같은 이름도 된다'),
  scopes: z
    .array(scope)
    .min(1)
    .refine((values) => new Set(values).size === values.length, {
      message: '범위가 중복됩니다',
    }),
});

export const serviceClientSchema = z.strictObject({
  clientId: z.string(),
  name: z.string(),
  scopes: z.array(scope),
  revokedAt: z.iso
    .datetime()
    .nullable()
    .describe('폐기 시각. null이면 사용 중'),
});
export const issuedServiceClientSchema = serviceClientSchema.extend({
  token: z
    .string()
    .describe(
      'svc_로 시작하는 토큰. 이 응답에서 한 번만 보여 주고 다시 조회할 수 없다',
    ),
});
export const serviceClientListSchema = z.strictObject({
  items: z.array(serviceClientSchema),
});
