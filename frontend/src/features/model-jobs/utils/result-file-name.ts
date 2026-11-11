import type { ModelVersion } from './model-versions';

/** 결과 파일 이름 줄기 상한 (BE `RESULT_STEM_MAX`, UTF-16 길이) */
const STEM_MAX = 100;
const RESERVED = '\\/:*?"<>|';

/** 서버가 거절하는 글자: 경로 구분 · Windows 예약 문자 · 제어문자 (BE `hasForbiddenFileNameChar`와 같은 규칙) */
function forbidden(c: string) {
  const code = c.codePointAt(0) ?? 0;
  return code < 0x20 || code === 0x7f || RESERVED.includes(c);
}

/**
 * '이 모양으로 진행'에서 등록할 결과 파일 이름 (QA A-10). 서버 기본 이름은 계획의 영어 대상 이름("cat figurine")이라
 * 화면이 해석의 한국어 대상 이름(subjectKo)을 넘긴다. 모델 칩 이름(genChipName)과 같게 처음 모양의 이름을 먼저 쓰고,
 * 수정 N을 골라도 이름은 같다. 서버가 거절할 글자는 _로 바꾸고 100자로 자른다(AI가 낸 이름이라 400으로 막히지 않게).
 * 이름을 모르거나 생성이 아닌 흐름(올린 파일 고치기: 서버가 "{원본 이름}_수정")이면 undefined로 서버에 맡긴다
 */
export function resultFileName(
  versions: readonly ModelVersion[],
  jobId: string,
): string | undefined {
  const first = versions[0];
  if (first?.job.kind !== 'GENERATE') return undefined;
  const target = versions.find((v) => v.job.jobId === jobId);
  const subject =
    first.interpretation?.subjectKo ?? target?.interpretation?.subjectKo;
  if (!subject) return undefined;
  // 서버는 끝의 .stl을 떼고 줄기를 본다
  const cleaned = [...subject.trim().replace(/\.stl$/i, '').trim()]
    .map((c) => (forbidden(c) ? '_' : c))
    .join('');
  let stem = '';
  // 글자(코드 포인트) 단위로 자른다: 이모지 같은 두 칸 글자를 반으로 자르지 않게
  for (const c of cleaned) {
    if (stem.length + c.length > STEM_MAX) break;
    stem += c;
  }
  return stem.trim() || undefined;
}
