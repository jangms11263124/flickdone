import { z } from 'zod';
import { orderShippingSchema } from '../orders/order-creation.schema';

/** 회원당 저장할 수 있는 배송지 수 (docs/api.md 2장 배송지) */
export const ADDRESS_LIMIT = 10;
export const ADDRESS_LABEL_MAX = 30;
const NOTE_MAX = 200;

/** 고르는 칸(배송지 이름): 폼이 빈 칸을 ""로 보내도 없음으로 받는다 */
const optionalLabel = z
  .string()
  .trim()
  .max(ADDRESS_LABEL_MAX)
  .transform((value) => value || undefined)
  .optional()
  .describe('배송지 이름(집·회사). 빈 칸("")은 없음');

/** 수정에서 지울 수 있는 칸: null·빈 칸("")이면 지운다 */
const clearableText = (max: number) =>
  z
    .union([z.null(), z.string().trim().max(max)])
    .transform((value) => value || null)
    .optional();

/**
 * 배송지 추가. 받는 분·연락처·주소 규칙은 주문의 `shipping`과 같은 스키마를 써서
 * 저장한 배송지를 그대로 주문에 쓸 수 있다 (연락처는 숫자만 저장)
 */
export const createAddressSchema = orderShippingSchema.extend({
  label: optionalLabel,
  isDefault: z
    .boolean()
    .optional()
    .describe(
      '기본 배송지로 지정. 첫 배송지는 이 값과 상관없이 기본 배송지가 된다',
    ),
});
export type CreateAddressCommand = z.infer<typeof createAddressSchema>;

/** 배송지 수정. 보낸 항목만 바꾼다 */
export const updateAddressSchema = orderShippingSchema
  .omit({ note: true })
  .partial()
  .extend({
    label: clearableText(ADDRESS_LABEL_MAX).describe(
      '배송지 이름. null·빈 칸("")이면 지운다',
    ),
    note: clearableText(NOTE_MAX).describe(
      '배송 요청. null·빈 칸("")이면 지운다',
    ),
    isDefault: z
      .literal(true)
      .optional()
      .describe(
        '기본 배송지로 지정. 해제는 다른 배송지를 기본으로 지정해서 한다(false는 400)',
      ),
  })
  .refine((value) => Object.values(value).some((v) => v !== undefined), {
    message: '바꿀 항목이 없습니다',
  });
export type UpdateAddressCommand = z.infer<typeof updateAddressSchema>;

// 응답 형식 (문서용이자 e2e에서 실제 응답을 이 스키마로 확인). strict라 문서에 없는 필드가 새면 테스트가 실패
export const addressResponseSchema = z.strictObject({
  addressId: z.string(),
  label: z.string().nullable().describe('배송지 이름'),
  recipientName: z.string(),
  phone: z.string().describe('받는 분 연락처 (숫자만)'),
  postalCode: z.string(),
  address1: z.string(),
  address2: z.string(),
  note: z.string().nullable().describe('배송 요청'),
  isDefault: z.boolean(),
});
export type AddressResponse = z.infer<typeof addressResponseSchema>;

export const addressListResponseSchema = z.strictObject({
  items: z
    .array(addressResponseSchema)
    .describe('기본 배송지가 맨 앞, 그다음은 최근에 추가한 순'),
  limit: z.int().describe('저장할 수 있는 최대 개수'),
});
export type AddressListResponse = z.infer<typeof addressListResponseSchema>;
