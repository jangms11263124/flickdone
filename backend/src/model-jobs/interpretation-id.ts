import { safeEqual, type AuthKeys } from '../auth/auth-crypto';
import type { ModelJobPlan } from './model-jobs.schema';

type Generative = ModelJobPlan['generative'];

/**
 * 해석 ID `int_번호.서명` (58자). 서명은 고객과 해석이 낸 생성형 단계(모드·promptEn·대상)를 묶어,
 * 금지 내용 검사(/interpret)를 거친 문장만 그 고객이 그대로 접수하게 한다 (227 후속, S15P31D110-258).
 * 서버에 보관하지 않으므로 JWT_SECRET을 바꾸면 이전 해석은 다시 해석해야 한다
 */
export function signInterpretationId(
  keys: AuthKeys,
  traceId: string,
  customerId: string,
  generative: Generative,
): string {
  const signed = JSON.stringify([
    traceId,
    customerId,
    generative?.mode ?? null,
    generative?.promptEn ?? null,
    generative?.subject ?? null,
    // 열린 면도 고객이 바꿔 보내지 못하게 묶는다(311). 없으면 붙이지 않아 이전 해석 ID가 그대로 맞는다
    ...(generative?.openings === undefined ? [] : [generative.openings]),
    // 고치는 쪽도 같은 방식으로 묶는다(11/16). 없으면 붙이지 않아 이전 해석 ID가 그대로 맞는다
    ...(generative?.editSide === undefined
      ? []
      : [{ editSide: generative.editSide }]),
    ...(generative?.editRoute === undefined
      ? []
      : [{ editRoute: generative.editRoute }]),
  ]);
  return `${traceId}.${keys.interpretationSignature(signed)}`;
}

/** 이 고객이 받은 해석 ID이고, 그 해석의 생성형 단계와 같은지 */
export function isInterpretationOf(
  keys: AuthKeys,
  interpretationId: string,
  customerId: string,
  generative: Generative,
): boolean {
  const dot = interpretationId.lastIndexOf('.');
  return (
    dot > 0 &&
    safeEqual(
      interpretationId,
      signInterpretationId(
        keys,
        interpretationId.slice(0, dot),
        customerId,
        generative,
      ),
    )
  );
}
